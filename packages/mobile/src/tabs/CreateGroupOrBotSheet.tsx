import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  LIVING_PALETTE_IDS,
  LIVING_PATTERNS,
  THREE_PACE_SHAPES,
  encodeLivingAvatarSpec,
  parseLivingAvatarSpec,
  type AiEngineId,
  type AppBootstrapSnapshot,
  type Bot,
  type EngineAccountStatus,
} from "@3pace/shared";
import { BotAvatar, LivingAvatarEditor, PersonAvatar } from "@3pace/ui";
import { Check, ChevronDown, Copy, Loader2, QrCode, X } from "lucide-react";
import { getAuthHeaders, resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { BrandLogoIcon, brandDisplayName, engineToBrand } from "../lib/brandModels.tsx";

export type CreateSheetMode = "group" | "bot" | "friend";

export interface CreateGroupOrBotSheetProps {
  initialMode: CreateSheetMode;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  initialFriendIds?: string[];
  initialBotIds?: string[];
  onOpenThread: (threadId: string) => void;
  onClose: () => void;
  onRefresh?: () => Promise<void>;
}

type ApiWithOptionalRefresh = MobileApiClient & {
  refresh?: () => Promise<void>;
};

interface PeerProfileLookup {
  name?: string;
  avatarUrl?: string | null;
  bio?: string;
  online?: boolean;
}

function pickRandom<T>(list: readonly T[], exclude?: T): T {
  if (list.length <= 1) return list[0]!;
  let picked = list[Math.floor(Math.random() * list.length)]!;
  for (let i = 0; i < 4 && picked === exclude; i++) {
    picked = list[Math.floor(Math.random() * list.length)]!;
  }
  return picked;
}

function randomLivingLook(prevEncodedShape?: string, prevColor?: string): { shape: string; color: string } {
  const prevSpec = prevEncodedShape ? parseLivingAvatarSpec(prevEncodedShape, prevColor, "mobile-create") : null;
  const nextShape = pickRandom(THREE_PACE_SHAPES, prevSpec?.shape);
  const nextPattern = pickRandom(LIVING_PATTERNS, prevSpec?.pattern);
  const nextColor = pickRandom(LIVING_PALETTE_IDS, prevSpec?.paletteId);
  const nextGlasses = Math.random() < 0.25;
  return {
    shape: encodeLivingAvatarSpec({
      shape: nextShape,
      pattern: nextPattern,
      glasses: nextGlasses,
    }),
    color: nextColor,
  };
}

function extractNameFromShareCard(raw: string): string {
  const qIdx = raw.indexOf("?");
  if (qIdx >= 0) {
    try {
      const params = new URLSearchParams(raw.slice(qIdx + 1));
      const name = params.get("name")?.trim();
      if (name) return name;
    } catch {
      // Ignore malformed query
    }
  }
  const clean = raw.replace(/^iroh:\/\//i, "").split("?")[0]?.trim() || "";
  return clean ? `节点 ${clean.slice(0, 8)}` : "";
}

export function CreateGroupOrBotSheet({
  initialMode,
  snapshot,
  api,
  initialFriendIds,
  initialBotIds,
  onOpenThread,
  onClose,
  onRefresh,
}: CreateGroupOrBotSheetProps) {
  const [mode, setMode] = useState<CreateSheetMode>(initialMode);
  const base = api.baseUrl.replace(/\/+$/, "");

  const triggerRefresh = async () => {
    try {
      await onRefresh?.();
      await (api as ApiWithOptionalRefresh).refresh?.();
    } catch {
      // SSE sync fallback
    }
  };

  // --- Mode: Group ---
  const [groupName, setGroupName] = useState("");
  const [selectedFriendIds, setSelectedFriendIds] = useState<string[]>(() => initialFriendIds ?? []);
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(() => {
    if (initialBotIds && initialBotIds.length > 0) return initialBotIds;
    if (initialFriendIds && initialFriendIds.length > 0) return [];
    return snapshot.bots[0] ? [snapshot.bots[0].id] : [];
  });
  const [submittingGroup, setSubmittingGroup] = useState(false);

  // Inline quick-create bot inside Group mode
  const [inlineBotOpen, setInlineBotOpen] = useState(false);
  const [inlineAvatarOpen, setInlineAvatarOpen] = useState(false);
  const [inlineBotName, setInlineBotName] = useState("");
  const [inlineBotRole, setInlineBotRole] = useState("");
  const [inlineBotShape, setInlineBotShape] = useState<string>(() => randomLivingLook().shape);
  const [inlineBotColor, setInlineBotColor] = useState<string>(() => pickRandom(LIVING_PALETTE_IDS));
  const [inlineCreatingBot, setInlineCreatingBot] = useState(false);
  const [locallyCreatedBots, setLocallyCreatedBots] = useState<Bot[]>([]);

  // --- Mode: Bot ---
  const [botName, setBotName] = useState("");
  const [botRole, setBotRole] = useState("");
  const [botShape, setBotShape] = useState<string>(() => randomLivingLook().shape);
  const [botColor, setBotColor] = useState<string>(() => pickRandom(LIVING_PALETTE_IDS));
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoading, setEnginesLoading] = useState(false);
  const [selectedEngineId, setSelectedEngineId] = useState<AiEngineId | "">("");
  const [selectedModelId, setSelectedModelId] = useState<string>("");
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [submittingBot, setSubmittingBot] = useState(false);

  // --- Mode: Friend ---
  const [myShareCard, setMyShareCard] = useState("");
  const [copiedCard, setCopiedCard] = useState(false);
  const [peerNodeInput, setPeerNodeInput] = useState("");
  const [friendNickname, setFriendNickname] = useState("");
  const [friendGreeting, setFriendGreeting] = useState(
    () => `你好，我是 ${snapshot.me.name || "我"}，加个好友一起协作`,
  );
  const [lookupState, setLookupState] = useState<"idle" | "loading" | "found" | "offline">("idle");
  const [peerProfile, setPeerProfile] = useState<PeerProfileLookup | null>(null);
  const [submittingFriend, setSubmittingFriend] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const lookupSeqRef = useRef(0);

  // Fetch locally connected engines when in bot mode or group inline bot creator
  useEffect(() => {
    if (mode !== "bot" && !(mode === "group" && inlineBotOpen)) return;
    if (engines.length > 0) return;
    let active = true;
    setEnginesLoading(true);
    setErrorMsg(null);
    void api
      .fetchEngines()
      .then((list) => {
        if (active) setEngines(list);
      })
      .catch(() => {
        if (active) setEngines([]);
      })
      .finally(() => {
        if (active) setEnginesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, inlineBotOpen, engines.length, api]);

  const connectedEngines = useMemo(() => {
    return engines.filter((e) => Boolean(e.available || e.cliInstalled || e.apiKeyConfigured));
  }, [engines]);

  const activeEngine = useMemo(() => {
    return (
      connectedEngines.find((e) => e.engine === selectedEngineId) ??
      connectedEngines[0] ??
      null
    );
  }, [connectedEngines, selectedEngineId]);

  const activeEngineModels = useMemo(() => {
    if (!activeEngine) return [];
    if (activeEngine.models && activeEngine.models.length > 0) return activeEngine.models;
    return [
      {
        id: activeEngine.defaultModel,
        label: activeEngine.defaultModelLabel || activeEngine.defaultModel,
      },
    ];
  }, [activeEngine]);

  useEffect(() => {
    if (!activeEngine) {
      setSelectedEngineId("");
      setSelectedModelId("");
      return;
    }
    if (selectedEngineId !== activeEngine.engine) {
      setSelectedEngineId(activeEngine.engine);
    }
    if (!activeEngineModels.some((m) => m.id === selectedModelId)) {
      setSelectedModelId(activeEngine.defaultModel || activeEngineModels[0]?.id || "");
    }
  }, [activeEngine, activeEngineModels, selectedEngineId, selectedModelId]);

  // Load own P2P share card when in friend mode
  useEffect(() => {
    if (mode !== "friend") return;
    let cancelled = false;
    void fetch(`${base}/api/p2p/status`, {
      headers: { ...getAuthHeaders() },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { shareCard?: string; nodeId?: string } | null) => {
        if (!cancelled && data) {
          setMyShareCard(data.shareCard || data.nodeId || "");
        }
      })
      .catch(() => {
        // Fallback to snapshot.me.irohNodeId
      });
    return () => {
      cancelled = true;
    };
  }, [mode, base]);

  // Debounced auto-lookup for P2P friend node ID
  useEffect(() => {
    if (mode !== "friend") return;
    const trimmed = peerNodeInput.trim();
    if (!trimmed) {
      lookupSeqRef.current += 1;
      setLookupState("idle");
      setPeerProfile(null);
      return;
    }
    const cleaned = trimmed.replace(/^iroh:\/\//i, "").split("?")[0]?.trim() ?? "";
    if (cleaned.length < 16) {
      setLookupState("idle");
      setPeerProfile(null);
      return;
    }
    const seq = ++lookupSeqRef.current;
    const timer = window.setTimeout(() => {
      setLookupState("loading");
      void (async () => {
        try {
          const res = await fetch(`${base}/api/p2p/profile/lookup`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...getAuthHeaders() },
            body: JSON.stringify({ nodeCard: trimmed, nodeId: trimmed, irohNodeId: trimmed }),
          });
          if (seq !== lookupSeqRef.current) return;
          if (res.ok) {
            const data = (await res.json()) as {
              ok?: boolean;
              online?: boolean;
              reachable?: boolean;
              profile?: { name?: string; avatarUrl?: string | null; bio?: string };
              name?: string;
              avatarUrl?: string | null;
            };
            const prof = data.profile ?? data;
            if (data.ok !== false && (prof?.name || prof?.avatarUrl)) {
              setPeerProfile({
                name: prof.name,
                avatarUrl: resolveAuthedMediaUrl(prof.avatarUrl, base),
                bio: data.profile?.bio,
                online: data.online !== false && data.reachable !== false,
              });
              setLookupState("found");
              return;
            }
          }
          // Fallback to api.lookupP2pProfile if present
          const viaApi = await api.lookupP2pProfile(trimmed);
          if (seq !== lookupSeqRef.current) return;
          if (viaApi?.name || viaApi?.avatarUrl) {
            setPeerProfile({
              name: viaApi.name,
              avatarUrl: resolveAuthedMediaUrl(viaApi.avatarUrl, base),
              online: viaApi.online,
            });
            setLookupState("found");
            return;
          }
          setPeerProfile(null);
          setLookupState("offline");
        } catch {
          if (seq !== lookupSeqRef.current) return;
          setPeerProfile(null);
          setLookupState("offline");
        }
      })();
    }, 360);
    return () => window.clearTimeout(timer);
  }, [mode, peerNodeInput, base, api]);

  const availableBots = useMemo(() => {
    const merged = [...snapshot.bots];
    for (const lb of locallyCreatedBots) {
      if (!merged.some((b) => b.id === lb.id)) {
        merged.push(lb);
      }
    }
    return merged;
  }, [snapshot.bots, locallyCreatedBots]);

  const activeFriends = useMemo(
    () => snapshot.friends.filter((f) => !f.removedByPeer),
    [snapshot.friends],
  );

  const toggleBot = (botId: string) => {
    setSelectedBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  };

  const toggleFriend = (friendId: string) => {
    setSelectedFriendIds((prev) =>
      prev.includes(friendId) ? prev.filter((id) => id !== friendId) : [...prev, friendId],
    );
  };

  const handleCreateGroup = async () => {
    const trimmed = groupName.trim();
    const hasMembers = selectedFriendIds.length > 0 || selectedBotIds.length > 0;
    if ((!trimmed && !hasMembers) || submittingGroup) return;
    const friendNameMap = new Map(activeFriends.map((f) => [f.id, f.name]));
    const botNameMap = new Map(availableBots.map((b) => [b.id, b.name]));
    const autoLabelNames = [
      ...selectedFriendIds.map((id) => friendNameMap.get(id)).filter((x): x is string => Boolean(x)),
      ...selectedBotIds.map((id) => botNameMap.get(id)).filter((x): x is string => Boolean(x)),
    ];
    const resolvedName =
      trimmed || (autoLabelNames.length > 0 ? `${autoLabelNames.slice(0, 3).join("、")} 群聊` : "新建群聊");
    setSubmittingGroup(true);
    setErrorMsg(null);
    try {
      const res = await api.createGroup({
        name: resolvedName,
        memberBotIds: selectedBotIds,
        memberFriendIds: selectedFriendIds,
      });
      if (!res.ok) {
        setErrorMsg("创建群聊失败，请重试");
        return;
      }
      await triggerRefresh();
      onClose();
      if (res.threadId) {
        onOpenThread(res.threadId);
      }
    } catch {
      setErrorMsg("网络连接失败，请检查桌面服务");
    } finally {
      setSubmittingGroup(false);
    }
  };

  const handleInlineCreateBot = async () => {
    const trimmedName = inlineBotName.trim();
    if (!trimmedName || !activeEngine || !selectedModelId || inlineCreatingBot) return;
    setInlineCreatingBot(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${base}/api/bots`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          name: trimmedName,
          title: inlineBotRole.trim() || "通用智能助手",
          engine: activeEngine.engine,
          model: selectedModelId,
          avatarShape: inlineBotShape,
          avatarColor: inlineBotColor,
          avatarCrop: "mascot",
        }),
      });
      if (!res.ok) {
        setErrorMsg("快捷创建机器人失败，请重试");
        return;
      }
      const data = (await res.json()) as { ok?: boolean; bot?: Bot };
      if (data.bot?.id) {
        const created = data.bot;
        setLocallyCreatedBots((prev) => (prev.some((b) => b.id === created.id) ? prev : [...prev, created]));
        setSelectedBotIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      }
      setInlineBotName("");
      setInlineBotRole("");
      const nextInlineLook = randomLivingLook(inlineBotShape, inlineBotColor);
      setInlineBotShape(nextInlineLook.shape);
      setInlineBotColor(nextInlineLook.color);
      setInlineAvatarOpen(false);
      setInlineBotOpen(false);
      await triggerRefresh();
    } catch {
      setErrorMsg("网络连接失败，请检查桌面服务");
    } finally {
      setInlineCreatingBot(false);
    }
  };

  const handleCreateBot = async () => {
    const trimmedName = botName.trim();
    if (!trimmedName || !activeEngine || !selectedModelId || submittingBot) return;
    setSubmittingBot(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${base}/api/bots`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          name: trimmedName,
          title: botRole.trim() || "通用智能助手",
          engine: activeEngine.engine,
          model: selectedModelId,
          avatarShape: botShape,
          avatarColor: botColor,
          avatarCrop: "mascot",
        }),
      });
      if (!res.ok) {
        setErrorMsg("创建机器人失败，请重试");
        return;
      }
      const data = (await res.json()) as { ok?: boolean; bot?: { dmThreadId?: string } };
      if (data.bot?.dmThreadId) {
        await api.updateThreadFlags(data.bot.dmThreadId, { markRead: true });
      }
      await triggerRefresh();
      onClose();
      if (data.bot?.dmThreadId) {
        onOpenThread(data.bot.dmThreadId);
      }
    } catch {
      setErrorMsg("网络连接失败，请检查桌面服务");
    } finally {
      setSubmittingBot(false);
    }
  };

  const resolvedFriendName =
    friendNickname.trim() || peerProfile?.name?.trim() || extractNameFromShareCard(peerNodeInput.trim());

  const handleAddFriend = async () => {
    const rawInput = peerNodeInput.trim();
    if (!rawInput || submittingFriend) return;
    const finalName = resolvedFriendName || "新好友";
    setSubmittingFriend(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${base}/api/friends`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          name: finalName,
          irohNodeId: rawInput,
          avatarUrl: peerProfile?.avatarUrl ?? null,
          greeting: friendGreeting.trim() || undefined,
        }),
      });
      if (!res.ok) {
        setErrorMsg("发送好友请求失败，请检查节点地址");
        return;
      }
      const data = (await res.json()) as { ok?: boolean; friend?: { dmThreadId?: string } };
      if (data.friend?.dmThreadId) {
        await api.updateThreadFlags(data.friend.dmThreadId, { markRead: true });
      }
      await triggerRefresh();
      onClose();
      if (data.friend?.dmThreadId) {
        onOpenThread(data.friend.dmThreadId);
      }
    } catch {
      setErrorMsg("网络连接失败，请检查桌面服务");
    } finally {
      setSubmittingFriend(false);
    }
  };

  const myDisplayNode = myShareCard || snapshot.me.irohNodeId;

  const copyMyNode = async () => {
    if (!myDisplayNode) return;
    try {
      await navigator.clipboard.writeText(myDisplayNode);
    } catch {
      // Ignore restricted clipboard
    }
    setCopiedCard(true);
    window.setTimeout(() => setCopiedCard(false), 1500);
  };

  const inputStyle: React.CSSProperties = {
    width: "100%",
    height: 42,
    borderRadius: 12,
    padding: "0 13px",
    border: "1px solid var(--m-border)",
    background: "var(--m-surface)",
    color: "var(--m-ink)",
    fontSize: 14,
    outline: "none",
  };

  const titleLabel =
    mode === "group" ? "新建群聊" : mode === "bot" ? "新建机器人" : "添加好友";

  return (
    <div className="tp-sheet-backdrop" onClick={onClose}>
      <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 14px 12px 16px",
          }}
        >
          <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em", color: "var(--m-ink)" }}>
            {titleLabel}
          </span>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="tp-tap"
            style={{
              width: 32,
              minWidth: 32,
              height: 32,
              minHeight: 32,
              border: "none",
              background: "transparent",
              color: "var(--m-ink-3)",
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="tp-hairline-b" style={{ padding: "9px 16px" }}>
          <div className="tp-capsule-strip">
            {(
              [
                { id: "group", label: "新建群聊" },
                { id: "bot", label: "新建机器人" },
                { id: "friend", label: "添加好友" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setMode(opt.id);
                  setErrorMsg(null);
                }}
                className={`tp-capsule-pill ${mode === opt.id ? "is-active" : ""}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Content */}
        <div className="tp-scroll-y" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
          {errorMsg && (
            <div
              style={{
                padding: "9px 12px",
                borderRadius: 11,
                border: "1px solid #FECACA",
                background: "#FEF2F2",
                color: "#DC2626",
                fontSize: 12.5,
                fontWeight: 500,
              }}
            >
              {errorMsg}
            </div>
          )}

          {/* GROUP MODE (Humans First, then AI Bots) */}
          {mode === "group" && (
            <>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-2)" }}>群聊名称</label>
                <input
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="例如：移动端体验重构组（留空按成员自动命名）"
                  style={inputStyle}
                />
              </div>

              {/* 1. Real Human Friends FIRST */}
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-2)" }}>
                  真实好友（已选 {selectedFriendIds.length}）
                </div>
                {activeFriends.length === 0 ? (
                  <div style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)" }}>
                    暂无已添加好友，可切换上方「添加好友」先建立连接
                  </div>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                    {activeFriends.map((friend) => {
                      const active = selectedFriendIds.includes(friend.id);
                      return (
                        <button
                          key={friend.id}
                          type="button"
                          onClick={() => toggleFriend(friend.id)}
                          className="tp-tap"
                          style={{
                            height: 36,
                            minHeight: 36,
                            padding: "0 11px 0 6px",
                            borderRadius: 999,
                            border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                            background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                            color: active ? "var(--m-capsule-ink)" : "var(--m-ink)",
                            fontSize: 12.5,
                            fontWeight: active ? 500 : 400,
                            gap: 6,
                          }}
                        >
                          <PersonAvatar
                            name={friend.name}
                            avatarUrl={resolveAuthedMediaUrl(friend.avatarUrl, base)}
                            size={22}
                            online={friend.status === "online"}
                          />
                          <span>{friend.name}</span>
                          {active && <Check size={12} strokeWidth={2.4} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2. AI Bots SECOND */}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-2)" }}>
                    AI 成员（已选 {selectedBotIds.length}）
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setInlineBotOpen((v) => !v);
                      setErrorMsg(null);
                    }}
                    className="tp-tap"
                    style={{
                      height: 26,
                      minHeight: 26,
                      padding: "0 9px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: inlineBotOpen ? "var(--m-subtle)" : "var(--m-surface)",
                      color: "var(--m-ink)",
                      fontSize: 11.5,
                      fontWeight: 500,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 3,
                    }}
                  >
                    <span>{inlineBotOpen ? "收起新建" : "+ 新建机器人"}</span>
                  </button>
                </div>

                {/* Inline Quick-Creator for spinning up a bot while creating a group */}
                {inlineBotOpen && (
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 14,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 9,
                    }}
                  >
                    <div style={{ fontSize: 11.5, fontWeight: 500, color: "var(--m-ink-2)" }}>
                      快捷新建机器人（创建后自动加入本群）
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <button
                        type="button"
                        title="点击随机更换形象"
                        onClick={() => {
                          const next = randomLivingLook(inlineBotShape, inlineBotColor);
                          setInlineBotShape(next.shape);
                          setInlineBotColor(next.color);
                        }}
                        className="tp-tap"
                        style={{
                          width: 42,
                          minWidth: 42,
                          height: 42,
                          minHeight: 42,
                          borderRadius: 12,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          flexShrink: 0,
                        }}
                      >
                        <BotAvatar
                          bot={{
                            id: "mobile-inline-bot",
                            name: inlineBotName.trim() || "Bot",
                            avatarShape: inlineBotShape,
                            avatarColor: inlineBotColor,
                          }}
                          size={34}
                        />
                      </button>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7, flex: 1, minWidth: 0 }}>
                        <input
                          value={inlineBotName}
                          onChange={(e) => setInlineBotName(e.target.value)}
                          placeholder="机器人名称，如 Nova"
                          style={{ ...inputStyle, height: 36, fontSize: 13, padding: "0 10px" }}
                        />
                        <input
                          value={inlineBotRole}
                          onChange={(e) => setInlineBotRole(e.target.value)}
                          placeholder="角色职责（选填）"
                          style={{ ...inputStyle, height: 36, fontSize: 13, padding: "0 10px" }}
                        />
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => setInlineAvatarOpen((v) => !v)}
                        className="tp-tap"
                        style={{
                          height: 26,
                          minHeight: 26,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: inlineAvatarOpen ? "var(--m-subtle)" : "var(--m-surface)",
                          color: "var(--m-ink-2)",
                          fontSize: 11.5,
                          fontWeight: 500,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        <span>{inlineAvatarOpen ? "收起外观与配饰" : "自定义外观与配饰"}</span>
                        <ChevronDown
                          size={12}
                          style={{
                            transform: inlineAvatarOpen ? "rotate(180deg)" : undefined,
                            transition: "transform 0.15s ease",
                          }}
                        />
                      </button>
                    </div>

                    {inlineAvatarOpen && (
                      <LivingAvatarEditor
                        compact
                        tabbed
                        initialTab="accessory"
                        seed="mobile-inline-bot"
                        name={inlineBotName.trim() || "Bot"}
                        shape={inlineBotShape}
                        color={inlineBotColor}
                        onChangeShape={setInlineBotShape}
                        onChangeColor={setInlineBotColor}
                      />
                    )}

                    {enginesLoading ? (
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--m-ink-3)" }}>
                        <Loader2 size={13} className="animate-spin" />
                        <span>正在读取已连接引擎…</span>
                      </div>
                    ) : connectedEngines.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--m-ink-3)", lineHeight: 1.45 }}>
                        暂未检测到本地已连接的 AI 引擎，请先在桌面端登录或配置 API。
                      </div>
                    ) : (
                      <>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                          {connectedEngines.map((eng) => {
                            const isSelected = activeEngine?.engine === eng.engine;
                            const brand = engineToBrand(eng.engine);
                            return (
                              <button
                                key={eng.engine}
                                type="button"
                                onClick={() => {
                                  setSelectedEngineId(eng.engine);
                                  setSelectedModelId(eng.defaultModel || eng.models?.[0]?.id || "");
                                }}
                                className="tp-tap"
                                style={{
                                  height: 28,
                                  minHeight: 28,
                                  padding: "0 9px",
                                  borderRadius: 999,
                                  border: isSelected ? "1px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                                  background: isSelected ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                  color: isSelected ? "var(--m-capsule-ink)" : "var(--m-ink)",
                                  fontSize: 11.5,
                                  fontWeight: isSelected ? 500 : 400,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 5,
                                }}
                              >
                                {brand && <BrandLogoIcon brand={brand} size={12} />}
                                <span>{eng.label}</span>
                              </button>
                            );
                          })}
                        </div>

                        {activeEngineModels.length > 0 && (
                          <select
                            aria-label="选择模型"
                            value={selectedModelId}
                            onChange={(e) => setSelectedModelId(e.target.value)}
                            style={{
                              ...inputStyle,
                              height: 36,
                              fontSize: 12.5,
                              padding: "0 10px",
                              fontFamily: "var(--font-mono)",
                            }}
                          >
                            {activeEngineModels.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label} ({m.id})
                              </option>
                            ))}
                          </select>
                        )}
                      </>
                    )}

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 2 }}>
                      <button
                        type="button"
                        onClick={() => setInlineBotOpen(false)}
                        className="tp-tap"
                        style={{
                          height: 30,
                          minHeight: 30,
                          padding: "0 10px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "var(--m-ink-2)",
                          fontSize: 12,
                          fontWeight: 400,
                        }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={!inlineBotName.trim() || !activeEngine || !selectedModelId || inlineCreatingBot}
                        onClick={() => void handleInlineCreateBot()}
                        className="tp-tap"
                        style={{
                          height: 30,
                          minHeight: 30,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 12,
                          fontWeight: 500,
                          opacity:
                            inlineBotName.trim() && activeEngine && selectedModelId && !inlineCreatingBot ? 1 : 0.4,
                        }}
                      >
                        {inlineCreatingBot ? "创建中…" : "创建并选中"}
                      </button>
                    </div>
                  </div>
                )}

                {availableBots.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--m-ink-3)" }}>暂无可用机器人，可点击右上角新建</div>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                    {availableBots.map((bot) => {
                      const active = selectedBotIds.includes(bot.id);
                      const isRemote = bot.isRemoteFriendBot === true;
                      return (
                        <button
                          key={bot.id}
                          type="button"
                          onClick={() => toggleBot(bot.id)}
                          className="tp-tap"
                          style={{
                            height: 36,
                            minHeight: 36,
                            padding: "0 11px 0 6px",
                            borderRadius: 999,
                            border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                            background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                            color: active ? "var(--m-capsule-ink)" : "var(--m-ink)",
                            fontSize: 12.5,
                            fontWeight: active ? 500 : 400,
                            gap: 6,
                          }}
                        >
                          <BotAvatar bot={bot} size={22} />
                          <span>{bot.name}</span>
                          {isRemote && (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 400,
                                padding: "1px 5px",
                                borderRadius: 999,
                                background: active ? "rgba(255,255,255,0.18)" : "var(--m-subtle)",
                                color: active ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                              }}
                            >
                              来自 {bot.ownerName || "好友"}
                            </span>
                          )}
                          {active && <Check size={12} strokeWidth={2.4} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={
                  (!groupName.trim() && selectedFriendIds.length === 0 && selectedBotIds.length === 0) ||
                  submittingGroup
                }
                onClick={() => void handleCreateGroup()}
                className="tp-tap"
                style={{
                  marginTop: 4,
                  height: 44,
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 14,
                  fontWeight: 500,
                  opacity:
                    (groupName.trim() || selectedFriendIds.length > 0 || selectedBotIds.length > 0) &&
                    !submittingGroup
                      ? 1
                      : 0.4,
                }}
              >
                {submittingGroup ? "正在创建…" : "创建并进入群聊"}
              </button>
            </>
          )}

          {/* BOT MODE — 1-Page 4-Tab Creation */}
          {mode === "bot" && (() => {
            const activeBrand = activeEngine ? engineToBrand(activeEngine.engine) : null;
            const activeModelOption =
              activeEngineModels.find((m) => m.id === selectedModelId) ?? activeEngineModels[0] ?? null;
            const engineBrandLabel = activeBrand ? brandDisplayName(activeBrand) : (activeEngine?.label ?? "");

            return (
              <>
                {/* Compact Top Row: Name + Role + Clickable Model Pill */}
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 0.92fr) minmax(0, 1.08fr)", gap: 7 }}>
                    <input
                      value={botName}
                      onChange={(e) => setBotName(e.target.value)}
                      placeholder="名称，如 Nova"
                      aria-label="机器人名称"
                      style={{ ...inputStyle, height: 38, fontSize: 13.5, padding: "0 11px" }}
                    />
                    <input
                      value={botRole}
                      onChange={(e) => setBotRole(e.target.value)}
                      placeholder="角色职责（选填）"
                      aria-label="角色与职责"
                      style={{ ...inputStyle, height: 38, fontSize: 13.5, padding: "0 11px" }}
                    />
                  </div>

                  {/* Clickable Model Pill -> opens clean modal selector */}
                  <button
                    type="button"
                    disabled={enginesLoading || connectedEngines.length === 0}
                    onClick={() => setModelPickerOpen(true)}
                    className="tp-tap"
                    style={{
                      width: "100%",
                      height: 38,
                      minHeight: 38,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      opacity: enginesLoading || connectedEngines.length === 0 ? 0.65 : 1,
                    }}
                  >
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      {enginesLoading ? (
                        <Loader2 size={13.5} className="animate-spin" style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                      ) : activeBrand ? (
                        <BrandLogoIcon brand={activeBrand} size={14} />
                      ) : (
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 999,
                            background: connectedEngines.length > 0 ? "#16A34A" : "var(--m-ink-3)",
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 550,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {enginesLoading
                          ? "正在检测已连接引擎…"
                          : connectedEngines.length === 0
                            ? "未检测到已连接引擎（请先在桌面端登录）"
                            : activeModelOption?.label || selectedModelId || activeEngine?.label || "选择模型"}
                      </span>
                      {!enginesLoading && engineBrandLabel && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            padding: "1.5px 7px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-3)",
                            flexShrink: 0,
                          }}
                        >
                          {engineBrandLabel}
                        </span>
                      )}
                    </div>
                    <ChevronDown size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  </button>
                </div>

                {/* 4-Tab Compact Living Avatar Editor (形状 | 纹路 | 颜色 | 配饰) */}
                <LivingAvatarEditor
                  compact
                  tabbed
                  seed="mobile-create-bot"
                  name={botName.trim() || "Bot"}
                  shape={botShape}
                  color={botColor}
                  onChangeShape={setBotShape}
                  onChangeColor={setBotColor}
                />

                <button
                  type="button"
                  disabled={!botName.trim() || !activeEngine || !selectedModelId || submittingBot}
                  onClick={() => void handleCreateBot()}
                  className="tp-tap"
                  style={{
                    marginTop: 2,
                    height: 44,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 14.5,
                    fontWeight: 650,
                    opacity: botName.trim() && activeEngine && selectedModelId && !submittingBot ? 1 : 0.4,
                  }}
                >
                  {submittingBot ? "正在创建…" : "创建机器人"}
                </button>

                {/* Clean Modal Model Selector */}
                {modelPickerOpen && (
                  <div
                    className="tp-sheet-backdrop"
                    onClick={() => setModelPickerOpen(false)}
                    style={{ zIndex: 140 }}
                  >
                    <div
                      className="tp-sheet-panel tp-safe-bottom"
                      onClick={(e) => e.stopPropagation()}
                      style={{ maxHeight: "74vh" }}
                    >
                      <div
                        className="tp-hairline-b"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "13px 14px 11px 16px",
                        }}
                      >
                        <span style={{ fontSize: 15, fontWeight: 650, color: "var(--m-ink)" }}>
                          选择 AI 引擎与模型
                        </span>
                        <button
                          type="button"
                          aria-label="关闭模型选择"
                          onClick={() => setModelPickerOpen(false)}
                          className="tp-tap"
                          style={{
                            width: 30,
                            minWidth: 30,
                            height: 30,
                            minHeight: 30,
                            border: "none",
                            background: "transparent",
                            color: "var(--m-ink-3)",
                          }}
                        >
                          <X size={17} />
                        </button>
                      </div>

                      <div className="tp-scroll-y" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          {connectedEngines.map((eng) => {
                            const isSelected = activeEngine?.engine === eng.engine;
                            const engBrand = engineToBrand(eng.engine);
                            const displayLabel = engBrand ? brandDisplayName(engBrand) : eng.label;
                            const isAntigravity = eng.engine === "antigravity" || eng.engine === "antigravity-acp";
                            return (
                              <button
                                key={eng.engine}
                                type="button"
                                onClick={() => {
                                  setSelectedEngineId(eng.engine);
                                  setSelectedModelId(eng.defaultModel || eng.models?.[0]?.id || "");
                                }}
                                className="tp-tap"
                                style={{
                                  height: 32,
                                  minHeight: 32,
                                  padding: "0 12px",
                                  borderRadius: 999,
                                  border: isSelected ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                                  background: isSelected ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                  color: isSelected ? "var(--m-capsule-ink)" : "var(--m-ink)",
                                  fontSize: 12.5,
                                  fontWeight: isSelected ? 550 : 450,
                                  gap: 5,
                                }}
                              >
                                {engBrand ? (
                                  <BrandLogoIcon brand={engBrand} size={13} />
                                ) : (
                                  <span
                                    style={{
                                      width: 6,
                                      height: 6,
                                      borderRadius: 999,
                                      background: isSelected ? "#4ADE80" : "#16A34A",
                                    }}
                                  />
                                )}
                                <span>{displayLabel}</span>
                                {isAntigravity && (
                                  <span style={{ fontSize: 10, fontWeight: 400, opacity: 0.72 }}>
                                    Antigravity
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>

                        {activeEngineModels.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            {activeEngineModels.map((m) => {
                              const selected = selectedModelId === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedModelId(m.id);
                                    setModelPickerOpen(false);
                                  }}
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    padding: "10px 12px",
                                    borderRadius: 12,
                                    border: selected ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                                    background: "var(--m-surface)",
                                    color: "var(--m-ink)",
                                    cursor: "pointer",
                                    textAlign: "left",
                                  }}
                                >
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontSize: 13.5, fontWeight: selected ? 650 : 500 }}>
                                      {m.label}
                                    </div>
                                    <div
                                      style={{
                                        fontSize: 11,
                                        fontFamily: "var(--font-mono)",
                                        color: "var(--m-ink-3)",
                                        marginTop: 1,
                                      }}
                                    >
                                      {m.id}
                                    </div>
                                  </div>
                                  {selected && <Check size={15} strokeWidth={2.3} style={{ flexShrink: 0 }} />}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          {/* FRIEND MODE */}
          {mode === "friend" && (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "11px 12px",
                  borderRadius: 13,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                }}
              >
                <QrCode size={26} strokeWidth={1.6} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink)" }}>我的 Iroh P2P 节点</div>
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
                    {myDisplayNode}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void copyMyNode()}
                  className="tp-tap"
                  style={{
                    height: 28,
                    minHeight: 28,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 11.5,
                    fontWeight: 600,
                    gap: 4,
                    flexShrink: 0,
                  }}
                >
                  {copiedCard ? <Check size={11.5} /> : <Copy size={11.5} />}
                  <span>{copiedCard ? "已复制" : "复制"}</span>
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>
                  对方 Iroh 节点地址 / 名片
                </label>
                <input
                  value={peerNodeInput}
                  onChange={(e) => setPeerNodeInput(e.target.value)}
                  placeholder="粘贴 iroh:// 节点地址，自动识别资料"
                  style={{ ...inputStyle, fontFamily: "var(--font-mono)", fontSize: 12.5 }}
                />
              </div>

              {/* Auto-lookup preview */}
              {lookupState === "loading" && (
                <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: "var(--m-ink-3)" }}>
                  <Loader2 size={13} className="animate-spin" />
                  <span>正在通过 P2P 查询对方资料…</span>
                </div>
              )}

              {lookupState === "found" && peerProfile && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 11,
                    padding: "11px 12px",
                    borderRadius: 13,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                  }}
                >
                  <PersonAvatar
                    name={peerProfile.name || "好友"}
                    avatarUrl={resolveAuthedMediaUrl(peerProfile.avatarUrl, base)}
                    size={38}
                    online={peerProfile.online}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ fontSize: 14, fontWeight: 650, color: "var(--m-ink)" }}>
                        {peerProfile.name || resolvedFriendName}
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 550,
                          color: peerProfile.online ? "#16A34A" : "var(--m-ink-3)",
                        }}
                      >
                        {peerProfile.online ? "在线" : "离线"}
                      </span>
                    </div>
                    {peerProfile.bio && (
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
                        {peerProfile.bio}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {lookupState === "offline" && (
                <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                  对方暂不在线，仍可直接发送好友请求（上线后自动送达）。
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>
                  备注名（可选，留空自动使用对方昵称）
                </label>
                <input
                  value={friendNickname}
                  onChange={(e) => setFriendNickname(e.target.value)}
                  placeholder={peerProfile?.name || resolvedFriendName || "自动识别"}
                  style={inputStyle}
                />
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>打招呼</label>
                <input
                  value={friendGreeting}
                  onChange={(e) => setFriendGreeting(e.target.value)}
                  placeholder="附上一句问候…"
                  style={inputStyle}
                />
              </div>

              <button
                type="button"
                disabled={!peerNodeInput.trim() || submittingFriend}
                onClick={() => void handleAddFriend()}
                className="tp-tap"
                style={{
                  marginTop: 4,
                  height: 44,
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 14.5,
                  fontWeight: 650,
                  opacity: peerNodeInput.trim() && !submittingFriend ? 1 : 0.4,
                }}
              >
                {submittingFriend ? "正在发送…" : "发送 P2P 好友请求"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
