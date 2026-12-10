import React, { useEffect, useMemo, useRef, useState } from "react";
import { BrandLogo } from "../../studio/BrandLogo.tsx";
import { ArrowLeft, Shuffle } from "lucide-react";
import {
  cleanModelDisplayName,
  getModelEffortOptions,
  resolveBrandSlug,
  resolveDefaultModelEffort,
  resolveVendorOrbMeta,
  type VendorOrbMeta,
} from "./data";
import type { EffortLevel, ModelBenchmarkEntry } from "./types";

interface VendorGroup {
  meta: VendorOrbMeta;
  models: ModelBenchmarkEntry[];
}

interface VendorOrbitPickerProps {
  models: ModelBenchmarkEntry[];
  onSelect: (model: ModelBenchmarkEntry, effort?: EffortLevel) => void;
  onRandom?: () => void;
  randomLabel?: string;
  defaultPreferredEffort?: EffortLevel;
  excludeModelIds?: Set<string>;
  satellitePlacement?: "below" | "around";
  compact?: boolean;
}

export function VendorOrbitPicker({
  models,
  onSelect,
  onRandom,
  randomLabel = "随机盲抽",
  defaultPreferredEffort = "medium",
  excludeModelIds,
  satellitePlacement = "below",
  compact = false,
}: VendorOrbitPickerProps) {
  const [activeVendorId, setActiveVendorId] = useState<string | null>(null);
  const [lockedVendorId, setLockedVendorId] = useState<string | null>(null);
  const [pickedModel, setPickedModel] = useState<ModelBenchmarkEntry | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const vendorGroups = useMemo<VendorGroup[]>(() => {
    const connected = models.filter((m) => m.connected !== false);
    const pool = connected.length > 0 ? connected : models;
    const map = new Map<string, VendorGroup>();
    const seenClean = new Set<string>();
    for (const m of pool) {
      if (excludeModelIds?.has(m.model)) continue;
      const meta = resolveVendorOrbMeta(m.model, m.engine, m.vendor);
      const cleanName = cleanModelDisplayName(m.displayName);
      const dedupeKey = `${meta.id}::${cleanName.toLowerCase()}`;
      if (seenClean.has(dedupeKey)) continue;
      seenClean.add(dedupeKey);
      const normalized = { ...m, displayName: cleanName };
      const existing = map.get(meta.id);
      if (existing) {
        existing.models.push(normalized);
      } else {
        map.set(meta.id, { meta, models: [normalized] });
      }
    }
    return Array.from(map.values()).map((g) => ({
      ...g,
      models: [...g.models].sort(
        (a, b) => (b.aaIntelligence ?? b.aaCoding ?? 0) - (a.aaIntelligence ?? a.aaCoding ?? 0),
      ),
    }));
  }, [models, excludeModelIds]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  const clearCloseTimer = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    clearCloseTimer();
    if (lockedVendorId || pickedModel) return;
    closeTimerRef.current = window.setTimeout(() => {
      setActiveVendorId(null);
    }, 200);
  };

  const handleModelClick = (m: ModelBenchmarkEntry) => {
    const nativeOptions = getModelEffortOptions(m);
    if (nativeOptions.length <= 1) {
      onSelect(m, (nativeOptions[0]?.value as EffortLevel | undefined) ?? undefined);
      return;
    }
    setPickedModel(m);
  };

  const effectiveVendorId = lockedVendorId ?? activeVendorId;
  const activeGroup = vendorGroups.find((g) => g.meta.id === effectiveVendorId) ?? null;

  const orbSize = compact ? 42 : 52;
  const iconSize = compact ? 20 : 25;

  // Step 2: Model picked -> show ONLY that model's exact native effort options!
  if (pickedModel) {
    const nativeOptions = getModelEffortOptions(pickedModel);
    const defaultVal = resolveDefaultModelEffort(pickedModel, defaultPreferredEffort);
    const slug = resolveBrandSlug(pickedModel.model, pickedModel.engine, pickedModel.vendor);

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="focus-sub-card"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 10,
          padding: compact ? "6px 10px" : "8px 12px",
          borderRadius: 999,
          flexWrap: "wrap",
          justifyContent: "center",
        }}
      >
        <button
          type="button"
          onClick={() => setPickedModel(null)}
          title="返回重选模型"
          style={{
            width: 26,
            height: 26,
            borderRadius: 999,
            border: "none",
            background: "#f4f4f5",
            color: "#52525b",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          <ArrowLeft size={13} />
        </button>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <BrandLogo slug={slug} name={pickedModel.displayName} size={16} iconSize={14} bare />
          <span style={{ fontSize: 12.5, fontWeight: 650, color: "#18181b" }}>{pickedModel.displayName}</span>
        </div>

        <div style={{ width: 1, height: 18, background: "rgba(15, 23, 42, 0.09)" }} />

        <span style={{ fontSize: 11, color: "#a1a1aa" }}>思考强度</span>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          {nativeOptions.map((opt) => {
            const isRecommended = opt.value === defaultVal;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onSelect(pickedModel, opt.value as EffortLevel)}
                className={`effort-pick-pill ${isRecommended ? "is-recommended" : ""}`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Step 1: Pure Connected Vendor Logo Orbs -> Hover/Click fans out clean model pills
  return (
    <div
      onMouseEnter={clearCloseTimer}
      onMouseLeave={scheduleClose}
      onClick={(e) => e.stopPropagation()}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 10,
        position: "relative",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: compact ? 8 : 12,
          padding: compact ? "6px 10px" : "8px 14px",
          borderRadius: 999,
          background: "rgba(255, 255, 255, 0.94)",
          backdropFilter: "blur(16px)",
          WebkitBackdropFilter: "blur(16px)",
          border: "1px solid rgba(15, 23, 42, 0.08)",
          boxShadow: "0 12px 32px rgba(15, 23, 42, 0.07), 0 2px 6px rgba(15, 23, 42, 0.03)",
        }}
      >
        {vendorGroups.map((group, idx) => {
          const isActive = effectiveVendorId === group.meta.id;
          return (
            <button
              key={group.meta.id}
              type="button"
              className={`vendor-orb-btn ${isActive ? "is-active" : ""}`}
              style={{
                width: orbSize,
                height: orbSize,
                animationDelay: `${idx * 40}ms`,
              }}
              onMouseEnter={() => {
                clearCloseTimer();
                setActiveVendorId(group.meta.id);
              }}
              onClick={() => {
                clearCloseTimer();
                if (lockedVendorId === group.meta.id) {
                  setLockedVendorId(null);
                  setActiveVendorId(null);
                } else {
                  setLockedVendorId(group.meta.id);
                  setActiveVendorId(group.meta.id);
                }
              }}
              title={`${group.meta.label} · ${group.models.length} 个可用模型`}
            >
              <BrandLogo slug={group.meta.slug} name={group.meta.label} size={orbSize} iconSize={iconSize} bare />
              <span className="vendor-orb-count">{group.models.length}</span>
            </button>
          );
        })}

        {onRandom && (
          <>
            <div style={{ width: 1, height: compact ? 20 : 24, background: "rgba(15, 23, 42, 0.08)" }} />
            <button
              type="button"
              className="vendor-orb-btn vendor-orb-random"
              style={{
                width: orbSize,
                height: orbSize,
                animationDelay: `${vendorGroups.length * 40}ms`,
              }}
              onMouseEnter={() => {
                clearCloseTimer();
                if (!lockedVendorId) setActiveVendorId(null);
              }}
              onClick={onRandom}
              title={randomLabel}
            >
              <Shuffle size={compact ? 15 : 18} strokeWidth={2} />
            </button>
          </>
        )}
      </div>

      {!activeGroup && (
        <div
          style={{
            fontSize: 11,
            color: "#a1a1aa",
            background: "rgba(255,255,255,0.88)",
            padding: "3px 10px",
            borderRadius: 999,
            border: "1px solid rgba(15,23,42,0.05)",
            pointerEvents: "none",
          }}
        >
          悬停厂商 Logo 选模型{onRandom ? " · 或点右侧盲抽" : ""}
        </div>
      )}

      {activeGroup && (
        <div
          className="satellite-cloud"
          onMouseEnter={clearCloseTimer}
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: 7,
            maxWidth: satellitePlacement === "around" ? 540 : 460,
            padding: "2px 4px",
          }}
        >
          {activeGroup.models.map((m, idx) => (
            <button
              key={m.id}
              type="button"
              className="satellite-model-pill"
              style={{
                animationDelay: `${idx * 24}ms`,
                padding: "7px 13px",
                gap: 7,
                cursor: "pointer",
                color: "#18181b",
                fontSize: 12.5,
                fontWeight: 580,
                whiteSpace: "nowrap",
              }}
              onClick={() => handleModelClick(m)}
            >
              <BrandLogo slug={activeGroup.meta.slug} name={activeGroup.meta.label} size={15} iconSize={13} bare />
              <span>{m.displayName}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
