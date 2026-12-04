import { PersonAvatar } from "@3pace/ui";
import { Check, Copy, Loader2, Search, Send, WifiOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi, type PeerProfileData } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import type { CreateFormProps } from "./CreateBotForm.tsx";

function truncateNodeId(id: string): string {
  if (id.length <= 30) return id;
  return `${id.slice(0, 18)}…${id.slice(-8)}`;
}

function extractNameFromCard(raw: string): string {
  const qIdx = raw.indexOf("?");
  if (qIdx >= 0) {
    try {
      const params = new URLSearchParams(raw.slice(qIdx + 1));
      const extracted = params.get("name")?.trim();
      if (extracted) return extracted;
      const cardParam = params.get("card")?.trim();
      if (cardParam) {
        const innerQ = cardParam.indexOf("?");
        if (innerQ >= 0) {
          const innerName = new URLSearchParams(cardParam.slice(innerQ + 1)).get("name")?.trim();
          if (innerName) return innerName;
        }
      }
      const nodeParam = params.get("nodeId")?.trim();
      if (nodeParam) {
        const cleanParam = nodeParam.replace(/^iroh:\/\//i, "").split("?")[0]?.trim() || "";
        if (cleanParam) return `节点 ${cleanParam.slice(0, 8)}`;
      }
    } catch {
      // ignore malformed query string
    }
  }
  const clean = raw.replace(/^iroh:\/\//i, "").split("?")[0]?.trim() || "";
  return clean ? `节点 ${clean.slice(0, 8)}` : "新好友";
}

function presenceMeta(presence?: PeerProfileData["presence"], online?: boolean) {
  if (online === false) {
    return { label: "离线", dot: "var(--ink-muted)", color: "var(--ink-tertiary)" };
  }
  if (presence === "focus") {
    return { label: "专注中", dot: "var(--status-warning)", color: "var(--status-warning)" };
  }
  if (presence === "busy") {
    return { label: "忙碌", dot: "var(--status-danger)", color: "var(--status-danger)" };
  }
  return { label: "在线", dot: "var(--status-online)", color: "var(--status-online)" };
}

export function AddFriendForm({ formId, onClose, onValidityChange, onSubmittingChange }: CreateFormProps) {
  const { snapshot, refreshSnapshot } = useAppState();

  const defaultGreeting = useMemo(
    () => `你好，我是 ${snapshot.me.name || "我"}，加个好友一起协作`,
    [snapshot.me.name],
  );

  const [irohNodeId, setIrohNodeId] = useState("");
  const [greeting, setGreeting] = useState(defaultGreeting);
  const [lookupState, setLookupState] = useState<"idle" | "loading" | "found" | "offline">("idle");
  const [peerProfile, setPeerProfile] = useState<PeerProfileData | null>(null);
  const [peerOnline, setPeerOnline] = useState<boolean>(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [myShareCard, setMyShareCard] = useState("");

  const lookupSeqRef = useRef(0);

  const trimmedNode = irohNodeId.trim();
  const hasInvalidPrefix =
    trimmedNode.length > 0 &&
    !trimmedNode.startsWith("iroh://") &&
    !trimmedNode.toLowerCase().startsWith("threepace://friend");
  const fallbackName = useMemo(() => extractNameFromCard(trimmedNode), [trimmedNode]);
  const resolvedName = peerProfile?.name?.trim() || fallbackName;
  const canSubmit = trimmedNode.length > 0 && !submitting;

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

  const runLookup = useCallback(async (rawNodeId: string) => {
    const value = rawNodeId.trim();
    if (!value) {
      setLookupState("idle");
      setPeerProfile(null);
      setPeerOnline(false);
      setLookupError(null);
      return;
    }

    const seq = ++lookupSeqRef.current;
    setLookupState("loading");
    setLookupError(null);

    try {
      const res = await desktopApi.lookupPeerProfile(value);
      if (seq !== lookupSeqRef.current) return;

      const nested = res.profile ?? null;
      const mergedProfile: PeerProfileData = {
        nodeId: nested?.nodeId ?? res.nodeId,
        irohNodeId: nested?.irohNodeId ?? res.irohNodeId ?? nested?.nodeId ?? res.nodeId,
        name: nested?.name ?? res.name,
        bio: nested?.bio ?? res.bio,
        avatarUrl: nested?.avatarUrl ?? res.avatarUrl ?? null,
        presence: nested?.presence ?? res.presence,
        publicBots: nested?.publicBots ?? res.publicBots,
      };
      const hasProfileData = Boolean(
        mergedProfile.name ||
          mergedProfile.avatarUrl ||
          mergedProfile.bio ||
          mergedProfile.nodeId ||
          (mergedProfile.publicBots && mergedProfile.publicBots.length > 0),
      );

      if (res.ok && hasProfileData) {
        setPeerProfile(mergedProfile);
        setPeerOnline(res.online !== false && res.reachable !== false);
        setLookupState("found");
      } else {
        setPeerProfile(null);
        setPeerOnline(false);
        setLookupError(res.error || "对方当前可能离线或暂未可达");
        setLookupState("offline");
      }
    } catch {
      if (seq !== lookupSeqRef.current) return;
      setPeerProfile(null);
      setPeerOnline(false);
      setLookupError("对方当前可能离线或暂未可达");
      setLookupState("offline");
    }
  }, []);

  // Debounced auto-lookup (~400ms) whenever user pastes or edits a node ID / share card
  useEffect(() => {
    if (!trimmedNode) {
      lookupSeqRef.current += 1;
      setLookupState("idle");
      setPeerProfile(null);
      setPeerOnline(false);
      setLookupError(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void runLookup(trimmedNode);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [trimmedNode, runLookup]);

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
    setSubmitError(null);
    try {
      const cleanGreeting = greeting.trim();
      const ok = await desktopApi.addFriend({
        name: resolvedName,
        irohNodeId: trimmedNode,
        note: cleanGreeting || undefined,
        greeting: cleanGreeting || undefined,
        avatarUrl: peerProfile?.avatarUrl ?? null,
        bio: peerProfile?.bio,
      });
      if (ok) {
        await refreshSnapshot();
        onClose();
      } else {
        setSubmitError("发送好友申请失败，请检查节点名片或本机服务状态。");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const statusInfo = presenceMeta(peerProfile?.presence, peerOnline);

  return (
    <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
      {/* Peer Node Card Input + Explicit Lookup Button */}
      <div>
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
          对方节点名片（iroh://...）
        </label>
        <div className="flex items-center gap-2">
          <input
            type="text"
            autoFocus
            value={irohNodeId}
            onChange={(e) => setIrohNodeId(e.target.value)}
            placeholder="粘贴对方的 iroh:// 节点名片，自动获取资料"
            className="tp-input font-mono-code min-w-0 flex-1"
            style={{ fontSize: 12.5 }}
          />
          <button
            type="button"
            disabled={!trimmedNode || lookupState === "loading"}
            onClick={() => void runLookup(trimmedNode)}
            className="tp-btn tp-btn-secondary shrink-0"
            style={{ height: 36, padding: "0 12px", fontSize: 12.5 }}
          >
            {lookupState === "loading" ? (
              <Loader2 size={13.5} className="animate-spin" />
            ) : (
              <Search size={13.5} />
            )}
            查询
          </button>
        </div>
        <div
          className="mt-1.5"
          style={{
            fontSize: 11.5,
            color: hasInvalidPrefix ? "var(--status-warning)" : "var(--ink-tertiary)",
          }}
        >
          {hasInvalidPrefix
            ? "节点名片通常以 iroh:// 开头，请确认是否粘贴完整。"
            : "粘贴后自动直连查询对方头像与昵称，无需手动填写。"}
        </div>
      </div>

      {/* Peer Preview Card */}
      {lookupState === "loading" ? (
        <div
          className="flex items-center gap-3 rounded-[12px] px-3.5 py-3"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <Loader2 size={16} className="animate-spin shrink-0" style={{ color: "var(--ink-tertiary)" }} />
          <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>正在通过 P2P 查询对方名片…</div>
        </div>
      ) : null}

      {lookupState === "found" && peerProfile ? (
        <div
          className="flex items-center gap-3.5 rounded-[12px] px-3.5 py-3"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-strong)" }}
        >
          <PersonAvatar
            name={resolvedName}
            avatarUrl={peerProfile.avatarUrl}
            size={46}
            online={peerOnline}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate" style={{ fontSize: 14.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                {resolvedName}
              </span>
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  background: "var(--bg-elevated)",
                  color: statusInfo.color,
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: statusInfo.dot }} />
                {statusInfo.label}
              </span>
            </div>
            <div
              className="mt-1 truncate"
              style={{ fontSize: 12, color: peerProfile.bio ? "var(--ink-secondary)" : "var(--ink-muted)" }}
            >
              {peerProfile.bio || truncateNodeId(trimmedNode)}
            </div>
          </div>
        </div>
      ) : null}

      {lookupState === "offline" && trimmedNode ? (
        <div
          className="flex items-start gap-3 rounded-[12px] px-3.5 py-3"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div
            className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
          >
            <WifiOff size={14} />
          </div>
          <div className="min-w-0 flex-1">
            <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
              {fallbackName}
              <span className="ml-2 font-normal" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                暂未在线
              </span>
            </div>
            <div className="mt-0.5" style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--ink-tertiary)" }}>
              {lookupError || "对方当前不在线"}。仍可直接发送离线好友申请，对方上线后将自动同步资料并收到你的申请。
            </div>
          </div>
        </div>
      ) : null}

      {/* Greeting Input + Primary Send Friend Request Button */}
      <div>
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
          打招呼附言
        </label>
        <input
          type="text"
          value={greeting}
          onChange={(e) => setGreeting(e.target.value)}
          placeholder={`你好，我是 ${snapshot.me.name || "我"}，加个好友一起协作`}
          className="tp-input w-full"
        />
      </div>

      <button
        type="submit"
        disabled={!canSubmit}
        className="tp-btn tp-btn-primary w-full justify-center"
        style={{ height: 38, fontSize: 13 }}
      >
        <Send size={13.5} />
        {submitting ? "正在发送申请…" : "发送好友申请"}
      </button>

      {submitError ? (
        <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{submitError}</div>
      ) : null}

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
