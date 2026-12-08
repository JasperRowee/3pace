import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { MiniAppItem } from "@3pace/shared";
import {
  Check,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  X,
} from "lucide-react";
import type { MobileApiClient, MobileStoreCatalogItem } from "../api.ts";

export interface MobileMiniAppStoreSheetProps {
  open: boolean;
  api: MobileApiClient;
  installedApps: MiniAppItem[];
  onOpenMiniApp: (appId: string) => void;
  onClose: () => void;
}

const CATEGORY_LABELS: Record<string, string> = {
  all: "全部",
  life: "生活",
  work: "效率",
  productivity: "效率",
  dev: "开发",
  developer: "开发",
  finance: "财务",
  health: "健康",
  learn: "学习",
  learning: "学习",
  creative: "创作",
  team: "团队",
  ai: "AI",
  utility: "工具",
  tools: "工具",
  other: "其他",
};

function getCategoryLabel(cat: string): string {
  const key = cat.trim().toLowerCase();
  return CATEGORY_LABELS[key] ?? cat;
}

export function MobileMiniAppStoreSheet({
  open,
  api,
  installedApps,
  onOpenMiniApp,
  onClose,
}: MobileMiniAppStoreSheetProps) {
  const [items, setItems] = useState<MobileStoreCatalogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [installingSlug, setInstallingSlug] = useState<string | null>(null);
  const [localInstalledMap, setLocalInstalledMap] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2200);
  }, []);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.fetchStoreCatalog();
      if (res.ok) {
        setItems(res.items);
      } else {
        setError(res.error || "加载小程序商城失败");
      }
    } catch {
      setError("无法连接电脑宿主机");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (!open) return;
    void loadCatalog();
  }, [open, loadCatalog]);

  const installedLookup = useMemo(() => {
    const byId = new Map<string, MiniAppItem>();
    const byName = new Map<string, MiniAppItem>();
    for (const app of installedApps) {
      byId.set(app.id, app);
      const cleanName = app.name.trim().toLowerCase();
      if (cleanName) byName.set(cleanName, app);
    }
    return { byId, byName };
  }, [installedApps]);

  const resolveInstalledAppId = useCallback(
    (item: MobileStoreCatalogItem): string | null => {
      if (localInstalledMap[item.slug]) return localInstalledMap[item.slug]!;
      if (item.installedAppId && installedLookup.byId.has(item.installedAppId)) {
        return item.installedAppId;
      }
      const slugCandidateIds = [item.slug, `store_${item.slug}`, `miniapp_${item.slug}`];
      for (const cid of slugCandidateIds) {
        if (installedLookup.byId.has(cid)) return cid;
      }
      const matchedByName = installedLookup.byName.get(item.name.trim().toLowerCase());
      if (matchedByName) return matchedByName.id;
      return item.installedAppId ?? null;
    },
    [localInstalledMap, installedLookup],
  );

  const categories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = ["all"];
    for (const item of items) {
      const cat = (item.category || "other").trim().toLowerCase();
      if (cat && !seen.has(cat)) {
        seen.add(cat);
        list.push(cat);
      }
    }
    return list;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      const itemCat = (item.category || "other").trim().toLowerCase();
      if (category !== "all" && itemCat !== category) return false;
      if (!q) return true;
      const haystack = `${item.name} ${item.shortDesc ?? ""} ${item.description ?? ""} ${item.slug} ${getCategoryLabel(itemCat)}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [items, category, query]);

  const handleInstall = async (item: MobileStoreCatalogItem) => {
    if (installingSlug) return;
    setInstallingSlug(item.slug);
    try {
      const res = await api.installStoreApp(item.slug);
      if (res.ok) {
        const resolvedId = res.appId || res.app?.id || `store_${item.slug}`;
        setLocalInstalledMap((prev) => ({ ...prev, [item.slug]: resolvedId }));
        showToast(res.alreadyInstalled ? `「${item.name}」已安装` : `已安装「${item.name}」`);
      } else {
        showToast(res.error || "安装失败");
      }
    } finally {
      setInstallingSlug((cur) => (cur === item.slug ? null : cur));
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="小程序商城"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 110,
        background: "rgba(0, 0, 0, 0.36)",
        backdropFilter: "blur(6px)",
        WebkitBackdropFilter: "blur(6px)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          height: "88dvh",
          maxHeight: "calc(100dvh - max(var(--tp-safe-top, 0px), env(safe-area-inset-top, 0px), 16px))",
          background: "var(--m-canvas)",
          borderTopLeftRadius: 22,
          borderTopRightRadius: 22,
          borderTop: "0.5px solid var(--m-border)",
          boxShadow: "0 -12px 40px rgba(0, 0, 0, 0.16)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Drag handle */}
        <div style={{ display: "flex", justifyContent: "center", paddingTop: 8, paddingBottom: 4 }}>
          <span
            style={{
              width: 36,
              height: 4,
              borderRadius: 999,
              background: "var(--m-border)",
            }}
          />
        </div>

        {/* Header */}
        <div
          style={{
            padding: "6px 16px 10px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span
              style={{
                width: 28,
                height: 28,
                borderRadius: 9,
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Store size={15} strokeWidth={2} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "var(--m-ink)", letterSpacing: "-0.01em" }}>
                小程序商城
              </div>
              <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                {items.length > 0 ? `${items.length} 款精选本地小程序 · 一键安装` : "浏览并一键安装本地小程序"}
              </div>
            </div>
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              onClick={() => void loadCatalog()}
              disabled={loading}
              aria-label="刷新商城"
              className="tp-tap"
              style={{
                width: 32,
                height: 32,
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : undefined} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="tp-tap"
              style={{
                width: 32,
                height: 32,
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Search input */}
        <div style={{ padding: "0 16px 10px" }}>
          <div
            style={{
              height: 38,
              borderRadius: 12,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              padding: "0 11px",
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Search size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索小程序名称、功能或分类…"
              style={{
                flex: 1,
                minWidth: 0,
                border: "none",
                outline: "none",
                background: "transparent",
                color: "var(--m-ink)",
                fontSize: 13.5,
              }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空搜索"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  padding: 2,
                  display: "inline-flex",
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Category pills */}
        {categories.length > 1 && (
          <div
            className="tp-scroll-x"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "0 16px 10px",
              flexShrink: 0,
            }}
          >
            {categories.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className="tp-tap"
                  style={{
                    height: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: active ? "none" : "0.5px solid var(--m-border)",
                    background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                    color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    fontSize: 12,
                    fontWeight: active ? 600 : 500,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  {getCategoryLabel(cat)}
                </button>
              );
            })}
          </div>
        )}

        {/* Catalog List */}
        <div
          className="tp-scroll-y"
          style={{
            flex: 1,
            minHeight: 0,
            padding: "2px 16px calc(max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 12px) + 18px)",
          }}
        >
          {loading && items.length === 0 ? (
            <div
              style={{
                padding: "40px 16px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
                color: "var(--m-ink-3)",
                fontSize: 13,
              }}
            >
              <Loader2 size={20} className="animate-spin" />
              <span>正在加载小程序商城…</span>
            </div>
          ) : error && items.length === 0 ? (
            <div
              style={{
                padding: "36px 16px",
                textAlign: "center",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
              }}
            >
              <div style={{ fontSize: 13, color: "var(--m-ink-3)" }}>{error}</div>
              <button
                type="button"
                onClick={() => void loadCatalog()}
                className="tp-tap"
                style={{
                  height: 34,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                重试
              </button>
            </div>
          ) : filteredItems.length === 0 ? (
            <div
              style={{
                padding: "36px 16px",
                textAlign: "center",
                fontSize: 13,
                color: "var(--m-ink-3)",
              }}
            >
              没有匹配的小程序
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
              {filteredItems.map((item) => {
                const installedId = resolveInstalledAppId(item);
                const isInstalled = Boolean(installedId || item.installed);
                const isInstalling = installingSlug === item.slug;
                const accent = item.accent && /^#[0-9a-f]{3,8}$/i.test(item.accent) ? item.accent : undefined;
                const initial = item.name.trim().slice(0, 1).toUpperCase() || "A";
                return (
                  <div
                    key={item.slug}
                    style={{
                      padding: "12px",
                      borderRadius: 14,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      boxShadow: "var(--m-card-shadow)",
                      display: "flex",
                      alignItems: "center",
                      gap: 11,
                    }}
                  >
                    <span
                      style={{
                        width: 38,
                        height: 38,
                        borderRadius: 11,
                        border: "0.5px solid var(--m-border)",
                        background: accent
                          ? `color-mix(in srgb, ${accent} 14%, var(--m-canvas))`
                          : "var(--m-canvas)",
                        color: accent ?? "var(--m-ink)",
                        fontSize: 15,
                        fontWeight: 700,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {item.icon && item.icon.length <= 2 ? item.icon : initial}
                    </span>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 14,
                            fontWeight: 650,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.name}
                        </span>
                        {item.category && (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 550,
                              padding: "1.5px 6px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-3)",
                              flexShrink: 0,
                            }}
                          >
                            {getCategoryLabel(item.category)}
                          </span>
                        )}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--m-ink-3)",
                          marginTop: 2,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                          lineHeight: 1.38,
                        }}
                      >
                        {item.shortDesc || item.description || "本地运行 · 数据留在你的设备"}
                      </div>
                    </div>

                    {isInstalled && installedId ? (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenMiniApp(installedId);
                        }}
                        className="tp-tap"
                        style={{
                          height: 32,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-subtle)",
                          color: "var(--m-ink)",
                          fontSize: 12,
                          fontWeight: 600,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          flexShrink: 0,
                        }}
                      >
                        <ExternalLink size={12} />
                        <span>打开</span>
                      </button>
                    ) : isInstalled ? (
                      <span
                        style={{
                          height: 32,
                          padding: "0 10px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-3)",
                          fontSize: 12,
                          fontWeight: 550,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          flexShrink: 0,
                        }}
                      >
                        <Check size={12} />
                        <span>已安装</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(installingSlug)}
                        onClick={() => void handleInstall(item)}
                        className="tp-tap"
                        style={{
                          height: 32,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 12,
                          fontWeight: 600,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          flexShrink: 0,
                          opacity: installingSlug && !isInstalling ? 0.55 : 1,
                        }}
                      >
                        {isInstalling ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Download size={12} />
                        )}
                        <span>{isInstalling ? "安装中" : "安装"}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {toast && (
          <div
            role="status"
            style={{
              position: "fixed",
              left: "50%",
              bottom: "calc(max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 12px) + 22px)",
              transform: "translateX(-50%)",
              zIndex: 120,
              padding: "8px 14px",
              borderRadius: 999,
              background: "var(--m-capsule-bg, #111315)",
              color: "var(--m-capsule-ink, #FFFFFF)",
              fontSize: 12.5,
              fontWeight: 550,
              boxShadow: "0 8px 24px rgba(0,0,0,0.2)",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              whiteSpace: "nowrap",
              pointerEvents: "none",
            }}
          >
            <Sparkles size={13} />
            <span>{toast}</span>
          </div>
        )}
      </div>
    </div>
  );
}
