import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import type { CreateFormProps } from "./CreateBotForm.tsx";

function truncateNodeId(id: string): string {
  if (id.length <= 30) return id;
  return `${id.slice(0, 18)}…${id.slice(-8)}`;
}

export function AddFriendForm({ formId, onClose, onValidityChange, onSubmittingChange }: CreateFormProps) {
  const { snapshot, refreshSnapshot } = useAppState();

  const [friendName, setFriendName] = useState("");
  const [irohNodeId, setIrohNodeId] = useState("");
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [myShareCard, setMyShareCard] = useState("");

  const trimmedNode = irohNodeId.trim();
  const hasInvalidPrefix = trimmedNode.length > 0 && !trimmedNode.startsWith("iroh://");
  const canSubmit = friendName.trim().length > 0 && !submitting;

  useEffect(() => {
    let cancelled = false;
    const apiOrigin =
      typeof window !== "undefined" && window.location.protocol === "file:"
        ? "http://127.0.0.1:19300"
        : "";
    void fetch(`${apiOrigin}/api/p2p/status`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { shareCard?: string; nodeId?: string } | null) => {
        if (!cancelled && data) {
          setMyShareCard(data.shareCard || data.nodeId || "");
        }
      })
      .catch(() => {
        // ignore status fetch error
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    onValidityChange(canSubmit);
  }, [canSubmit, onValidityChange]);

  useEffect(() => {
    onSubmittingChange(submitting);
  }, [submitting, onSubmittingChange]);

  const handleNodeCardChange = (rawValue: string) => {
    setIrohNodeId(rawValue);
    if (!friendName.trim()) {
      const qIdx = rawValue.indexOf("?");
      if (qIdx >= 0) {
        try {
          const params = new URLSearchParams(rawValue.slice(qIdx + 1));
          const extractedName = params.get("name")?.trim();
          if (extractedName) {
            setFriendName(extractedName);
          }
        } catch {
          // ignore malformed query string
        }
      }
    }
  };

  const handleCopyMyNode = async () => {
    let myNode = myShareCard || snapshot.me.irohNodeId || "";
    if (!myShareCard) {
      try {
        const apiOrigin =
          typeof window !== "undefined" && window.location.protocol === "file:"
            ? "http://127.0.0.1:19300"
            : "";
        const res = await fetch(`${apiOrigin}/api/p2p/status`);
        if (res.ok) {
          const data = (await res.json()) as { shareCard?: string; nodeId?: string };
          const fresh = data.shareCard || data.nodeId || "";
          if (fresh) {
            setMyShareCard(fresh);
            myNode = fresh;
          }
        }
      } catch {
        // ignore fetch errors
      }
    }
    if (!myNode) return;
    try {
      await navigator.clipboard.writeText(myNode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const ok = await desktopApi.addFriend({
        name: friendName.trim(),
        irohNodeId: trimmedNode,
      });
      if (ok) {
        await refreshSnapshot();
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
      <div>
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>
          好友名称
        </label>
        <input
          type="text"
          autoFocus
          value={friendName}
          onChange={(e) => setFriendName(e.target.value)}
          placeholder="输入对方的昵称或备注名"
          className="tp-input w-full"
        />
      </div>

      <div>
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>
          节点名片（iroh://...）
        </label>
        <input
          type="text"
          value={irohNodeId}
          onChange={(e) => handleNodeCardChange(e.target.value)}
          placeholder="iroh://node_..."
          className="tp-input font-mono-code w-full"
          style={{ fontSize: 12.5 }}
        />
        <div
          className="mt-1.5"
          style={{
            fontSize: 11.5,
            color: hasInvalidPrefix ? "var(--status-warning)" : "var(--ink-tertiary)",
          }}
        >
          {hasInvalidPrefix
            ? "节点名片通常以 iroh:// 开头，请确认是否粘贴完整。"
            : "粘贴对方的 iroh:// 节点名片即可建立端到端直连；留空将生成占位联系人。"}
        </div>
      </div>

      {/* Own irohNodeId bar */}
      <div
        className="mt-1 flex items-center justify-between gap-2 rounded-[12px] px-3 py-2.5"
        style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="min-w-0">
          <div style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>我的节点名片</div>
          <div
            className="font-mono-code truncate"
            style={{ fontSize: 12, color: "var(--ink-primary)", marginTop: 1 }}
            title={myShareCard || snapshot.me.irohNodeId}
          >
            {truncateNodeId(myShareCard || snapshot.me.irohNodeId || "iroh://local")}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleCopyMyNode()}
          className="tp-btn tp-btn-secondary tp-btn-xs shrink-0"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? "已复制" : "复制我的节点名片"}
        </button>
      </div>
    </form>
  );
}
