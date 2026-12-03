import React, { useEffect, useRef, useState } from "react";
import { PersonAvatar } from "@3pace/ui";
import { Check, Copy, QrCode, Search, X } from "lucide-react";

export interface LookedUpPeerProfile {
  name?: string;
  bio?: string;
  avatarUrl?: string | null;
  online?: boolean;
  presence?: "online" | "focus" | "busy";
  error?: string;
}

export interface AddFriendSheetProps {
  myIrohNodeId: string;
  myName?: string;
  onLookupProfile?: (irohNodeId: string) => Promise<LookedUpPeerProfile | null>;
  onAdd: (
    name: string,
    irohNodeId: string,
    greeting?: string,
    meta?: { avatarUrl?: string | null; bio?: string },
  ) => void;
  onClose: () => void;
}

function cleanNodeInput(raw: string): string {
  return raw.trim();
}

function deriveFallbackName(rawInput: string): string {
  const cleaned = rawInput
    .trim()
    .replace(/^(iroh|3pace):\/\//i, "")
    .split(/[?#/\s]/)[0] ?? "";
  return cleaned.length > 0 ? `节点 ${cleaned.slice(0, 8)}` : "P2P 好友";
}

function normalizeNodeForSubmit(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return "";
  // Preserve full share card URI if it carries query params/metadata, otherwise strip redundant iroh:// prefix
  if (trimmed.includes("?")) return trimmed;
  return trimmed.replace(/^iroh:\/\//i, "");
}

export function AddFriendSheet({
  myIrohNodeId,
  myName,
  onLookupProfile,
  onAdd,
  onClose,
}: AddFriendSheetProps) {
  const defaultGreeting = `你好，我是 ${myName?.trim() || "我"}，加个好友一起协作`;
  const [friendIrohId, setFriendIrohId] = useState("");
  const [greeting, setGreeting] = useState(defaultGreeting);
  const [copied, setCopied] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupResult, setLookupResult] = useState<LookedUpPeerProfile | null>(null);
  const [lookupAttempted, setLookupAttempted] = useState(false);

  const reqSeqRef = useRef(0);
  const debounceRef = useRef<number | null>(null);

  const normalizedMyIroh = myIrohNodeId.startsWith("iroh://")
    ? myIrohNodeId
    : `iroh://${myIrohNodeId}`;

  const runLookup = async (rawValue: string) => {
    const cleaned = cleanNodeInput(rawValue);
    if (!onLookupProfile || cleaned.length < 12) return;
    const seq = ++reqSeqRef.current;
    setLookingUp(true);
    setLookupAttempted(true);
    try {
      const res = await onLookupProfile(cleaned);
      if (seq !== reqSeqRef.current) return;
      setLookupResult(res);
    } catch {
      if (seq !== reqSeqRef.current) return;
      setLookupResult(null);
    } finally {
      if (seq === reqSeqRef.current) {
        setLookingUp(false);
      }
    }
  };

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
    };
  }, []);

  const handleNodeChange = (nextVal: string) => {
    setFriendIrohId(nextVal);
    setLookupResult(null);
    setLookupAttempted(false);

    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }

    const stripped = nextVal.trim().replace(/^(iroh|3pace):\/\//i, "");
    if (onLookupProfile && stripped.length >= 24) {
      debounceRef.current = window.setTimeout(() => {
        void runLookup(nextVal);
      }, 240);
    }
  };

  const copyMyIroh = async () => {
    try {
      await navigator.clipboard.writeText(normalizedMyIroh);
    } catch {
      // Ignore in restricted frames
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const canSubmit = friendIrohId.trim().length > 0;
  const resolvedName = lookupResult?.name?.trim() || deriveFallbackName(friendIrohId);

  const handleSubmit = () => {
    const rawNode = normalizeNodeForSubmit(friendIrohId);
    if (!rawNode) return;
    onAdd(resolvedName, rawNode, greeting.trim() || undefined, {
      avatarUrl: lookupResult?.avatarUrl ?? null,
      bio: lookupResult?.bio,
    });
    onClose();
  };

  return (
    <div className="tp-sheet-backdrop" onClick={onClose}>
      <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 16px 12px",
          }}
        >
          <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
            添加 P2P 好友
          </span>
          <button
            type="button"
            className="tp-tap"
            onClick={onClose}
            aria-label="关闭"
            style={{
              border: "none",
              background: "transparent",
              color: "var(--m-ink-3)",
              minWidth: 32,
              minHeight: 32,
            }}
          >
            <X size={18} />
          </button>
        </div>

        <div
          className="tp-scroll-y"
          style={{ padding: "14px 16px 18px", display: "flex", flexDirection: "column", gap: 12 }}
        >
          {/* Copy my node card shortcut */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "10px 12px",
              borderRadius: 14,
              border: "1px solid var(--m-border)",
              background: "var(--m-surface)",
            }}
          >
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <QrCode size={17} strokeWidth={1.75} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink)" }}>
                复制我的节点名片
              </div>
              <div
                style={{
                  fontSize: 11,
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
                padding: "0 11px",
                borderRadius: 999,
                border: "1px solid var(--m-border)",
                background: "var(--m-canvas)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 600,
                gap: 4,
                flexShrink: 0,
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          </div>

          {/* Node ID input + lookup button */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <label
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: "var(--m-ink-2)",
              }}
            >
              对方 Iroh 节点地址
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                value={friendIrohId}
                onChange={(e) => handleNodeChange(e.target.value)}
                placeholder="粘贴对方 iroh:// 节点公钥或名片"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 42,
                  borderRadius: 12,
                  padding: "0 12px",
                  border: "1px solid var(--m-border)",
                  background: "var(--m-canvas)",
                  color: "var(--m-ink)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 12.5,
                  outline: "none",
                }}
              />
              {onLookupProfile && (
                <button
                  type="button"
                  disabled={lookingUp || friendIrohId.trim().length < 12}
                  onClick={() => void runLookup(friendIrohId)}
                  className="tp-tap"
                  style={{
                    height: 42,
                    minHeight: 42,
                    padding: "0 12px",
                    borderRadius: 12,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 12.5,
                    fontWeight: 600,
                    gap: 5,
                    flexShrink: 0,
                    opacity: lookingUp || friendIrohId.trim().length < 12 ? 0.45 : 1,
                  }}
                >
                  <Search size={13} />
                  <span>{lookingUp ? "查询中" : "查询名片"}</span>
                </button>
              )}
            </div>
          </div>

          {/* Lookup preview card */}
          {lookingUp && (
            <div
              style={{
                padding: "11px 12px",
                borderRadius: 12,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
                fontSize: 12.5,
                color: "var(--m-ink-3)",
              }}
            >
              正在通过 Iroh P2P 查询对方名片…
            </div>
          )}

          {!lookingUp && lookupResult?.name && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 11,
                padding: "11px 12px",
                borderRadius: 14,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
              }}
            >
              <PersonAvatar
                name={lookupResult.name}
                avatarUrl={lookupResult.avatarUrl}
                size={40}
                online={Boolean(lookupResult.online)}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span
                    style={{
                      fontSize: 14.5,
                      fontWeight: 650,
                      color: "var(--m-ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {lookupResult.name}
                  </span>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: 11,
                      fontWeight: 600,
                      color: lookupResult.online ? "var(--status-online)" : "var(--m-ink-3)",
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        background: lookupResult.online ? "var(--status-online)" : "var(--m-ink-3)",
                      }}
                    />
                    {lookupResult.online ? "在线" : "离线"}
                  </span>
                </div>
                {lookupResult.bio ? (
                  <div
                    style={{
                      fontSize: 12,
                      color: "var(--m-ink-3)",
                      marginTop: 2,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {lookupResult.bio}
                  </div>
                ) : (
                  <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                    已自动获取对方公开资料
                  </div>
                )}
              </div>
            </div>
          )}

          {!lookingUp && lookupAttempted && !lookupResult?.name && (
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 12,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
                fontSize: 12,
                color: "var(--m-ink-3)",
                lineHeight: 1.5,
              }}
            >
              对方节点暂未在线或未返回公开名片，仍可直接发送好友请求（将暂以「{resolvedName}」记录，握手后自动同步昵称与头像）。
            </div>
          )}

          {/* Optional greeting note */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <label
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: "var(--m-ink-2)",
              }}
            >
              打招呼附言
            </label>
            <input
              value={greeting}
              onChange={(e) => setGreeting(e.target.value)}
              placeholder={defaultGreeting}
              style={{
                height: 42,
                borderRadius: 12,
                padding: "0 12px",
                border: "1px solid var(--m-border)",
                background: "var(--m-canvas)",
                color: "var(--m-ink)",
                fontSize: 14,
                outline: "none",
              }}
            />
          </div>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="tp-tap"
            style={{
              height: 44,
              borderRadius: 12,
              border: "none",
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 14.5,
              fontWeight: 650,
              marginTop: 2,
              opacity: canSubmit ? 1 : 0.4,
            }}
          >
            发送好友请求
          </button>
        </div>
      </div>
    </div>
  );
}
