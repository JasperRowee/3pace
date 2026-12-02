import React, { useRef, useState } from "react";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import { PersonAvatar } from "@3pace/ui";
import { Camera, Check, Copy, Cpu, Laptop, Moon, Pencil, RefreshCw, Server, Smartphone, Sun } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { MobileRootHeader } from "../MobileHeader.tsx";

export interface MeTabProps {
  snapshot: AppBootstrapSnapshot;
  api?: MobileApiClient;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onRefresh: () => Promise<void>;
}

function normalizeRatePercent(rate: number): number {
  if (rate <= 1 && rate > 0) return Math.round(rate * 100);
  return Math.round(rate);
}

export function MeTab({ snapshot, api, theme, onToggleTheme, onRefresh }: MeTabProps) {
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [nameDraft, setNameDraft] = useState(snapshot.me.name);
  const [savingProfile, setSavingProfile] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  const hasNativeIosBridge = Boolean(
    typeof window !== "undefined" &&
      (window as unknown as { webkit?: { messageHandlers?: { threePace?: { postMessage?: (m: unknown) => void } } } })
        .webkit?.messageHandlers?.threePace,
  );

  const openNativeHostSetup = () => {
    const wk = (window as unknown as {
      webkit?: { messageHandlers?: { threePace?: { postMessage?: (m: unknown) => void } } };
    }).webkit;
    wk?.messageHandlers?.threePace?.postMessage?.({ action: "openHostSetup" });
  };

  const handleSaveName = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed || !api) return;
    setSavingProfile(true);
    try {
      await api.updateMe({ name: trimmed });
      setEditingProfile(false);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !api) return;
    setSavingProfile(true);
    try {
      const att = await api.uploadAttachment(file);
      if (att?.url) {
        await api.updateMe({ avatarUrl: att.url });
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const pairedMac = snapshot.me.pairedDevices.find((d) => d.platform === "mac");
  const macHostName = pairedMac?.name ?? snapshot.bots[0]?.ownerDeviceName ?? "Sen's MacBook Pro";
  const macOnline = pairedMac ? pairedMac.online : snapshot.me.p2pOnline;
  const irohUri = snapshot.me.irohNodeId.startsWith("iroh://")
    ? snapshot.me.irohNodeId
    : `iroh://${snapshot.me.irohNodeId}`;

  const handleCopyIroh = async () => {
    try {
      await navigator.clipboard.writeText(irohUri);
    } catch {
      // Ignored inside restricted frames
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setTimeout(() => setRefreshing(false), 350);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "var(--m-canvas)" }}>
      <MobileRootHeader
        title="我的"
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        rightAction={
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="tp-filter-capsule"
          >
            <RefreshCw size={12.5} />
            <span>{refreshing ? "同步中…" : "同步"}</span>
          </button>
        }
      />

      <div className="tp-scroll-y" style={{ padding: "6px 16px 24px", display: "flex", flexDirection: "column", gap: 14 }}>
        {/* Dark Identity Hero Card */}
        <div
          style={{
            borderRadius: 22,
            background: "var(--m-hero-bg)",
            color: "var(--m-hero-ink)",
            padding: 18,
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: 1 }}>
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(e) => void handleAvatarUpload(e)}
              />
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                title="更换真实头像"
                style={{
                  position: "relative",
                  border: "none",
                  padding: 0,
                  background: "transparent",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <PersonAvatar
                  name={snapshot.me.name}
                  avatarUrl={snapshot.me.avatarUrl}
                  size={48}
                  online={snapshot.me.p2pOnline}
                />
                <span
                  style={{
                    position: "absolute",
                    right: -2,
                    bottom: -2,
                    width: 18,
                    height: 18,
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.92)",
                    color: "#0B0D0E",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Camera size={10} />
                </span>
              </button>

              <div style={{ minWidth: 0, flex: 1 }}>
                {editingProfile ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <input
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      style={{
                        height: 30,
                        borderRadius: 8,
                        border: "1px solid rgba(255,255,255,0.28)",
                        background: "rgba(255,255,255,0.12)",
                        color: "#FFFFFF",
                        padding: "0 8px",
                        fontSize: 14,
                        fontWeight: 600,
                        width: 130,
                        outline: "none",
                      }}
                    />
                    <button
                      type="button"
                      disabled={savingProfile}
                      onClick={() => void handleSaveName()}
                      style={{
                        height: 28,
                        padding: "0 10px",
                        borderRadius: 999,
                        border: "none",
                        background: "#FFFFFF",
                        color: "#0B0D0E",
                        fontSize: 11.5,
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      保存
                    </button>
                  </div>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <div style={{ fontSize: 19, fontWeight: 750, letterSpacing: "-0.02em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {snapshot.me.name}
                    </div>
                    {api && (
                      <button
                        type="button"
                        aria-label="编辑昵称"
                        onClick={() => {
                          setNameDraft(snapshot.me.name);
                          setEditingProfile(true);
                        }}
                        style={{
                          border: "none",
                          background: "transparent",
                          color: "rgba(255,255,255,0.65)",
                          padding: 2,
                          display: "inline-flex",
                          cursor: "pointer",
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                    )}
                  </div>
                )}
                <div style={{ fontSize: 12, color: "rgba(255,255,255,0.65)", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {snapshot.me.deviceName} · {macOnline ? `已直连 ${macHostName}` : `等待连接 ${macHostName}`}
                </div>
              </div>
            </div>
            <span
              style={{
                height: 24,
                padding: "0 9px",
                borderRadius: 999,
                background: "rgba(255,255,255,0.12)",
                fontSize: 11,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                flexShrink: 0,
              }}
            >
              {snapshot.me.p2pOnline ? "Iroh 在线" : "离线"}
            </span>
          </div>

          {hasNativeIosBridge && (
            <button
              type="button"
              onClick={openNativeHostSetup}
              className="tp-tap"
              style={{
                height: 36,
                borderRadius: 12,
                border: "1px solid rgba(255,255,255,0.14)",
                background: "rgba(255,255,255,0.08)",
                color: "#FFFFFF",
                fontSize: 12.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              <Server size={13} />
              <span>切换电脑宿主机地址（局域网 / Tailscale）</span>
            </button>
          )}

          <div
            style={{
              padding: "10px 12px",
              borderRadius: 14,
              background: "rgba(255,255,255,0.08)",
              border: "1px solid rgba(255,255,255,0.1)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 10.5, color: "rgba(255,255,255,0.58)", fontWeight: 600 }}>
                永久 Iroh P2P 节点名片
              </div>
              <div
                style={{
                  fontSize: 12,
                  fontFamily: "var(--font-mono)",
                  color: "#FFFFFF",
                  marginTop: 2,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {irohUri}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyIroh()}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 12px",
                borderRadius: 999,
                border: "none",
                background: "#FFFFFF",
                color: "#0B0D0E",
                fontSize: 12,
                fontWeight: 650,
                gap: 4,
                flexShrink: 0,
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          </div>
        </div>

        {/* Appearance Capsule Switch */}
        <div
          className="tp-light-card"
          style={{
            padding: "13px 15px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            {theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}
            <div>
              <div style={{ fontSize: 14, fontWeight: 650 }}>外观模式</div>
              <div style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>纯粹黑白单色视觉体系</div>
            </div>
          </div>

          <div className="tp-capsule-strip">
            <button
              type="button"
              onClick={() => {
                if (theme !== "light") onToggleTheme();
              }}
              className={`tp-capsule-pill ${theme === "light" ? "is-active" : ""}`}
            >
              浅色
            </button>
            <button
              type="button"
              onClick={() => {
                if (theme !== "dark") onToggleTheme();
              }}
              className={`tp-capsule-pill ${theme === "dark" ? "is-active" : ""}`}
            >
              深色
            </button>
          </div>
        </div>

        {/* Paired Devices */}
        <div className="tp-light-card" style={{ padding: "14px 15px", display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 650, color: "var(--m-ink-3)" }}>已配对设备</div>
          {snapshot.me.pairedDevices.map((dev) => (
            <div
              key={dev.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "6px 0",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    background: "var(--m-subtle)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {dev.platform === "mac" ? <Laptop size={15} /> : <Smartphone size={15} />}
                </span>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{dev.name}</div>
                  <div style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                    最近活跃 · {formatShortTime(dev.lastSeenAt)}
                  </div>
                </div>
              </div>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: 999,
                  background: dev.online ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                  color: dev.online ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                }}
              >
                {dev.online ? "直连中" : "休眠"}
              </span>
            </div>
          ))}
        </div>

        {/* Model Lab Monochrome Scoreboard */}
        {snapshot.models.length > 0 && (
          <div className="tp-light-card" style={{ padding: "14px 15px", display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Cpu size={14.5} />
                <span style={{ fontSize: 13.5, fontWeight: 650 }}>模型实验室 · Model Lab</span>
              </div>
              <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>本地胜率</span>
            </div>

            {snapshot.models.map((m) => {
              const winPct = normalizeRatePercent(m.localApprovalRate);
              return (
                <div key={m.id} className="tp-hairline-t" style={{ paddingTop: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span
                        style={{
                          fontSize: 13.5,
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {m.displayName}
                      </span>
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: "1px 6px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-2)",
                        }}
                      >
                        {m.engine}
                      </span>
                    </div>
                    <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 700 }}>
                      {winPct}%
                    </span>
                  </div>
                  <div
                    className="tp-tabular"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      fontSize: 11.5,
                      color: "var(--m-ink-3)",
                      marginTop: 4,
                    }}
                  >
                    <span>智商 {m.aaIntelligence}</span>
                    <span>·</span>
                    <span>代码 {m.aaCoding}</span>
                    <span>·</span>
                    <span>{m.localTasksCount} 次任务</span>
                    <span style={{ marginLeft: "auto" }}>{m.avgDurationSec}s</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
