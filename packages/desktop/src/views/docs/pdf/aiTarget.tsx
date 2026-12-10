/**
 * Explicit AI conversation choice for PDF Q&A and template fill-in (Astra #4): document content is only ever sent
 * to a group / bot conversation the user picked. A remembered AI-panel thread counts only while it is still one of
 * those conversations; there is no fallback to "the first group / bot / thread".
 */
import { MessageSquare } from "lucide-react";

export interface AiTargetOption {
  threadId: string;
  label: string;
  kind: "group" | "bot";
}

interface SnapshotLike {
  groups?: ReadonlyArray<{ threadId?: string | null; name?: string; removedByPeer?: boolean }>;
  bots?: ReadonlyArray<{ dmThreadId?: string | null; name?: string }>;
}

export function aiTargetOptions(snapshot: SnapshotLike | null | undefined): AiTargetOption[] {
  const out: AiTargetOption[] = [];
  const seen = new Set<string>();
  for (const g of snapshot?.groups ?? []) {
    if (!g?.threadId || g.removedByPeer || seen.has(g.threadId)) continue;
    seen.add(g.threadId);
    out.push({ threadId: g.threadId, label: g.name || "群聊", kind: "group" });
  }
  for (const b of snapshot?.bots ?? []) {
    if (!b?.dmThreadId || seen.has(b.dmThreadId)) continue;
    seen.add(b.dmThreadId);
    out.push({ threadId: b.dmThreadId, label: b.name || "Bot", kind: "bot" });
  }
  return out;
}

/** The chosen thread if it is still a valid option, else "" (= nothing may be sent). */
export function resolveAiTarget(chosen: string | null | undefined, options: readonly AiTargetOption[]): string {
  return chosen && options.some((o) => o.threadId === chosen) ? chosen : "";
}

export function AiTargetPicker({
  options,
  value,
  onChange,
  disabled,
}: {
  options: readonly AiTargetOption[];
  value: string;
  onChange: (threadId: string) => void;
  disabled?: boolean;
}) {
  return (
    <div data-ai-target-picker="" className="flex flex-col gap-1.5">
      <span className="text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
        发送到
      </span>
      {options.length === 0 ? (
        <span className="text-[11.5px]" style={{ color: "var(--ink-muted)" }}>
          暂无可用的群聊或 Bot
        </span>
      ) : (
        <div className="flex max-h-[92px] flex-wrap gap-1 overflow-y-auto">
          {options.map((o) => {
            const active = o.threadId === value;
            return (
              <button
                key={o.threadId}
                type="button"
                data-ai-target={o.threadId}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => onChange(o.threadId)}
                className="tp-press inline-flex h-6 max-w-[160px] cursor-pointer items-center gap-1 rounded-full px-2 text-[11.5px] disabled:opacity-40"
                style={{
                  background: active ? "var(--accent)" : "var(--bg-card)",
                  color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <MessageSquare size={11} strokeWidth={1.8} className="shrink-0" />
                <span className="truncate">{o.label}</span>
              </button>
            );
          })}
        </div>
      )}
      {!value ? (
        <span data-ai-target-required="" className="text-[11px] leading-[1.5]" style={{ color: "var(--ink-muted)" }}>
          先选择要协同的群聊或 Bot；选好之前不会发送任何文档内容。
        </span>
      ) : null}
    </div>
  );
}
