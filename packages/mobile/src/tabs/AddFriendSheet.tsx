import React, { useState } from "react";
import { Check, Copy, QrCode, X } from "lucide-react";

export interface AddFriendSheetProps {
  myIrohNodeId: string;
  onLookupProfile?: (irohNodeId: string) => Promise<{ name?: string; avatarUrl?: string | null; online?: boolean } | null>;
  onAdd: (name: string, irohNodeId: string) => void;
  onClose: () => void;
}

export function AddFriendSheet({ myIrohNodeId, onLookupProfile, onAdd, onClose }: AddFriendSheetProps) {
  const [friendName, setFriendName] = useState("");
  const [friendIrohId, setFriendIrohId] = useState("");
  const [copied, setCopied] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupHint, setLookupHint] = useState<string | null>(null);

  const handleNodeChange = (nextVal: string) => {
    setFriendIrohId(nextVal);
    setLookupHint(null);
    const cleaned = nextVal.trim().replace(/^iroh:\/\//i, "");
    if (onLookupProfile && cleaned.length >= 24) {
      setLookingUp(true);
      void onLookupProfile(cleaned)
        .then((res) => {
          if (res?.name) {
            setFriendName((prev) => prev.trim() || res.name || "");
            setLookupHint(`已找到节点：${res.name}${res.online ? " · 在线" : ""}`);
          }
        })
        .finally(() => setLookingUp(false));
    }
  };

  const normalizedMyIroh = myIrohNodeId.startsWith("iroh://") ? myIrohNodeId : `iroh://${myIrohNodeId}`;

  const copyMyIroh = async () => {
    try {
      await navigator.clipboard.writeText(normalizedMyIroh);
    } catch {
      // Ignore in restricted frames
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleSubmit = () => {
    const name = friendName.trim();
    if (!name) return;
    const rawNode = friendIrohId.trim().replace(/^iroh:\/\//i, "") || `iroh-peer-${Date.now().toString(36)}`;
    onAdd(name, rawNode);
    onClose();
  };

  return (
    <div className="tp-sheet-backdrop" onClick={onClose}>
      <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
        <div
          className="tp-hairline-b"
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px 12px" }}
        >
          <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>添加 P2P 好友</span>
          <button
            type="button"
            className="tp-tap"
            onClick={onClose}
            style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <div
            className="tp-action-card"
            style={{ flexDirection: "row", alignItems: "center", gap: 12 }}
          >
            <QrCode size={34} strokeWidth={1.6} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 650 }}>我的永久 Iroh P2P 节点</div>
              <div
                style={{
                  fontSize: 11.5,
                  fontFamily: "var(--font-mono)",
                  color: "var(--m-ink-3)",
                  marginTop: 2,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {normalizedMyIroh}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void copyMyIroh()}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 12px",
                borderRadius: 999,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 600,
                gap: 4,
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          </div>

          <input
            value={friendName}
            onChange={(e) => setFriendName(e.target.value)}
            placeholder="好友备注姓名（如 Alex）"
            style={{
              height: 44,
              borderRadius: 13,
              padding: "0 14px",
              border: "1px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink)",
              fontSize: 14.5,
              outline: "none",
            }}
          />
          <input
            value={friendIrohId}
            onChange={(e) => handleNodeChange(e.target.value)}
            placeholder="对方 iroh:// 节点公钥地址（粘贴自动识别）"
            style={{
              height: 44,
              borderRadius: 13,
              padding: "0 14px",
              border: "1px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink)",
              fontFamily: "var(--font-mono)",
              fontSize: 12.5,
              outline: "none",
            }}
          />
          {(lookingUp || lookupHint) && (
            <div style={{ fontSize: 12, color: lookupHint ? "#16A34A" : "var(--m-ink-3)", paddingLeft: 4 }}>
              {lookingUp ? "正在查询对方 P2P 资料…" : lookupHint}
            </div>
          )}

          <button
            type="button"
            onClick={handleSubmit}
            disabled={!friendName.trim()}
            className="tp-tap"
            style={{
              height: 44,
              borderRadius: 999,
              border: "none",
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 14.5,
              fontWeight: 650,
              opacity: friendName.trim() ? 1 : 0.4,
            }}
          >
            发送 P2P 好友握手请求
          </button>
        </div>
      </div>
    </div>
  );
}
