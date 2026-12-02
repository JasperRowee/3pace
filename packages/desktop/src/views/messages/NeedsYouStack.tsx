import type { NeedsYouItem } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import { ArrowUpRight } from "lucide-react";
import { useAppState } from "../../state/AppStateContext.tsx";

/** Everything waiting on you, gathered in your assistant's chat just above the composer: decide here, or jump to
 * the chat it came from. */
export function NeedsYouStack() {
  const { snapshot, resolveActionCard, openThread } = useAppState();
  const items = [...snapshot.needsYou].sort((a, b) => b.createdAt - a.createdAt);
  if (items.length === 0) return null;

  const botOf = (item: NeedsYouItem) => snapshot.bots.find((b) => b.id === item.botId);

  return (
    <section aria-label="等你拍板" className="tp-rise mb-2.5 flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between px-1">
        <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-secondary)" }}>等你拍板 · {items.length}</span>
      </div>
      {items.map((item) => {
        const bot = botOf(item);
        const card = item.actionCardId;
        return (
          <div
            key={item.id}
            className="flex items-center gap-3 rounded-[16px] py-2.5 pr-2.5 pl-3"
            style={{ background: "var(--bg-card)" }}
          >
            <BotAvatar bot={bot ?? { id: item.botId ?? item.id, name: item.botName ?? "Bot" }} size={26} />
            <div className="min-w-0 flex-1">
              <div className="truncate" style={{ fontSize: 13, lineHeight: 1.45 }}>
                {item.summary}
              </div>
              <div className="truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                {item.botName ? `${item.botName} · ` : ""}
                {item.threadTitle}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {card && item.kind === "permission" ? (
                <>
                  <button type="button" className="tp-btn tp-btn-ghost tp-btn-xs" onClick={() => void resolveActionCard(card, "denied")}>
                    拒绝
                  </button>
                  <button type="button" className="tp-btn tp-btn-secondary tp-btn-xs" onClick={() => void resolveActionCard(card, "approved_always")}>
                    一直允许
                  </button>
                  <button type="button" className="tp-btn tp-btn-primary tp-btn-xs" onClick={() => void resolveActionCard(card, "approved_once")}>
                    允许这一次
                  </button>
                </>
              ) : null}
              {card && item.kind === "login" ? (
                <button type="button" className="tp-btn tp-btn-primary tp-btn-xs" onClick={() => void resolveActionCard(card, "signed_in")}>
                  已登录，继续
                </button>
              ) : null}
              <button
                type="button"
                aria-label={`去 ${item.threadTitle} 看看`}
                title={`去 ${item.threadTitle} 看看`}
                className="tp-icon-btn"
                style={{ width: 26, height: 26 }}
                onClick={() => openThread(item.threadId)}
              >
                <ArrowUpRight size={14} />
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
