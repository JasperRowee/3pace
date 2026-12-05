import type { DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Check,
  Code2,
  Columns2,
  Copy,
  Hand,
  Layers,
  Monitor,
  MousePointerClick,
  PanelRight,
  Redo2,
  Smartphone,
  Sparkles,
  Tablet,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

type DesignViewMode = "canvas" | "split" | "code";
type ViewportId = "desktop" | "tablet" | "mobile";
type ZoomPreset = 50 | 75 | 100 | 125;

interface InspectedElement {
  path: number[];
  tagName: string;
  text: string;
  isLeafText: boolean;
  color: string;
  backgroundColor: string;
  fontSize: string;
  padding: string;
  borderRadius: string;
  className: string;
}

interface ElementPatch {
  text?: string;
  color?: string;
  backgroundColor?: string;
  fontSize?: string;
  padding?: string;
  borderRadius?: string;
  className?: string;
}

const VIEWPORTS: Record<ViewportId, { label: string; width: number; minHeight: number }> = {
  desktop: { label: "Desktop 1440", width: 1440, minHeight: 900 },
  tablet: { label: "Tablet 768", width: 768, minHeight: 1024 },
  mobile: { label: "Mobile 390", width: 390, minHeight: 844 },
};

const ZOOM_PRESETS: ZoomPreset[] = [50, 75, 100, 125];

export const UI_DESIGN_TEMPLATES: Array<{
  id: string;
  label: string;
  viewport: ViewportId;
  html: string;
}> = [
  {
    id: "saas",
    label: "SaaS 官网首屏",
    viewport: "desktop",
    html: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>3pace — AI Native Workspace</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif;
    background: #FFFFFF;
    color: #0F172A;
    line-height: 1.5;
  }
  .nav {
    max-width: 1180px; margin: 0 auto; padding: 20px 32px;
    display: flex; align-items: center; justify-content: space-between;
  }
  .brand { font-size: 18px; font-weight: 700; letter-spacing: -0.02em; }
  .nav-links { display: flex; gap: 28px; font-size: 14px; color: #475569; }
  .nav-cta {
    background: #0F172A; color: #FFFFFF; border: 0; border-radius: 999px;
    padding: 9px 18px; font-size: 13px; font-weight: 600;
  }
  .hero {
    max-width: 980px; margin: 56px auto 0; padding: 0 32px; text-align: center;
  }
  .eyebrow {
    display: inline-block; padding: 5px 14px; border-radius: 999px;
    background: #F1F5F9; color: #334155; font-size: 12px; font-weight: 600;
    margin-bottom: 20px;
  }
  .hero-title {
    font-size: 56px; font-weight: 750; letter-spacing: -0.035em; line-height: 1.1; color: #0F172A;
  }
  .hero-sub {
    max-width: 640px; margin: 20px auto 0; font-size: 18px; color: #64748B; line-height: 1.6;
  }
  .hero-actions {
    margin-top: 32px; display: flex; justify-content: center; gap: 14px;
  }
  .btn-primary {
    background: #0071E3; color: #FFFFFF; border: 0; border-radius: 12px;
    padding: 13px 26px; font-size: 15px; font-weight: 600;
  }
  .btn-secondary {
    background: #F8FAFC; color: #0F172A; border: 1px solid #E2E8F0; border-radius: 12px;
    padding: 13px 26px; font-size: 15px; font-weight: 600;
  }
  .features {
    max-width: 1120px; margin: 68px auto 72px; padding: 0 32px;
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px;
  }
  .card {
    background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 18px; padding: 26px;
    text-align: left;
  }
  .card-title { font-size: 17px; font-weight: 650; color: #0F172A; margin-bottom: 8px; }
  .card-desc { font-size: 14px; color: #64748B; line-height: 1.6; }
</style>
</head>
<body>
  <header class="nav">
    <div class="brand">3pace Studio</div>
    <nav class="nav-links">
      <span>产品矩阵</span>
      <span>设计画布</span>
      <span>本地模型</span>
      <span>定价</span>
    </nav>
    <button class="nav-cta">立即体验</button>
  </header>

  <main class="hero">
    <span class="eyebrow">v0.3.0 Creative &amp; AI Suite</span>
    <h1 class="hero-title">人与 AI 同频共创的下一代极简工作空间</h1>
    <p class="hero-sub">将文档、虚拟表格、可编程演示文稿、UI 画布与媒体导演融为一体，本地优先、零延迟协作。</p>
    <div class="hero-actions">
      <button class="btn-primary">免费下载 macOS 版</button>
      <button class="btn-secondary">探索交互示例</button>
    </div>
  </main>

  <section class="features">
    <div class="card">
      <h3 class="card-title">AI 原生 UI 画布</h3>
      <p class="card-desc">直接渲染标准 HTML/CSS，点击任意元素实时精调样式并一键导出干净代码。</p>
    </div>
    <div class="card">
      <h3 class="card-title">矢量级 PDF 与 16:9 演示</h3>
      <p class="card-desc">可视化编辑与源码双视图同步，支持原生无损矢量 PDF 导出与全屏演讲模式。</p>
    </div>
    <div class="card">
      <h3 class="card-title">本地 FFmpeg 媒体导演</h3>
      <p class="card-desc">角色资产一致性管理、时间轴实时预演与一键硬编 MP4 成片导出。</p>
    </div>
  </section>
</body>
</html>`,
  },
  {
    id: "ios",
    label: "iOS App 首页",
    viewport: "mobile",
    html: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>iOS App Home</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    background: #F2F2F7; color: #1C1C1E; min-height: 100vh;
    padding: 18px 18px 90px;
  }
  .status { display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; margin-bottom: 18px; }
  .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; }
  .greet { font-size: 13px; color: #8E8E93; }
  .title { font-size: 26px; font-weight: 750; letter-spacing: -0.02em; }
  .avatar { width: 38px; height: 38px; border-radius: 999px; background: #1C1C1E; color: #FFF; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 14px; }
  .balance-card {
    background: linear-gradient(135deg, #111827 0%, #1E293B 100%);
    color: #FFFFFF; border-radius: 22px; padding: 22px; margin-bottom: 16px;
  }
  .bal-label { font-size: 12px; color: #94A3B8; }
  .bal-num { font-size: 32px; font-weight: 750; margin-top: 6px; letter-spacing: -0.02em; }
  .bal-tag { display: inline-block; margin-top: 10px; font-size: 11px; padding: 4px 10px; border-radius: 999px; background: rgba(52,211,153,0.2); color: #34D399; }
  .actions { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 20px; }
  .act { background: #FFFFFF; border-radius: 16px; padding: 14px 10px; text-align: center; font-size: 12.5px; font-weight: 600; color: #1C1C1E; }
  .section-title { font-size: 15px; font-weight: 700; margin-bottom: 10px; }
  .list { display: flex; flex-direction: column; gap: 10px; }
  .item {
    background: #FFFFFF; border-radius: 16px; padding: 14px 16px;
    display: flex; justify-content: space-between; align-items: center;
  }
  .item-name { font-size: 14px; font-weight: 600; }
  .item-sub { font-size: 11.5px; color: #8E8E93; margin-top: 2px; }
  .item-val { font-size: 14px; font-weight: 700; color: #0071E3; }
</style>
</head>
<body>
  <div class="status">
    <span>9:41</span>
    <span>5G · 100%</span>
  </div>
  <div class="header">
    <div>
      <div class="greet">周六 · 早上好</div>
      <div class="title">今日概览</div>
    </div>
    <div class="avatar">S</div>
  </div>
  <div class="balance-card">
    <div class="bal-label">本月创意产出指数</div>
    <div class="bal-num">94.8 分</div>
    <div class="bal-tag">较上周提升 +12.4%</div>
  </div>
  <div class="actions">
    <div class="act">新建画布</div>
    <div class="act">AI 灵感</div>
    <div class="act">快速导出</div>
  </div>
  <div class="section-title">最近协作项目</div>
  <div class="list">
    <div class="item">
      <div>
        <div class="item-name">v0.3 官网首屏改版</div>
        <div class="item-sub">2 分钟前 · 已同步桌面端</div>
      </div>
      <div class="item-val">进行中</div>
    </div>
    <div class="item">
      <div>
        <div class="item-name">产品发布会 16:9 演示</div>
        <div class="item-sub">昨天 · 12 页幻灯片</div>
      </div>
      <div class="item-val">已导出</div>
    </div>
    <div class="item">
      <div>
        <div class="item-name">品牌宣传片分镜脚本</div>
        <div class="item-sub">3 天前 · 6 个镜头</div>
      </div>
      <div class="item-val">待渲染</div>
    </div>
  </div>
</body>
</html>`,
  },
  {
    id: "analytics",
    label: "数据分析工作台",
    viewport: "desktop",
    html: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>数据分析工作台</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    background: #F8FAFC; color: #0F172A; display: flex; min-height: 100vh;
  }
  .sidebar {
    width: 230px; background: #FFFFFF; border-right: 1px solid #E2E8F0;
    padding: 22px 16px; display: flex; flex-direction: column; gap: 6px;
  }
  .logo { font-size: 15px; font-weight: 700; padding: 4px 10px 16px; }
  .menu-item { padding: 9px 12px; border-radius: 10px; font-size: 13px; color: #475569; font-weight: 500; }
  .menu-item.active { background: #0F172A; color: #FFFFFF; }
  .main { flex: 1; padding: 28px 32px; display: flex; flex-direction: column; gap: 20px; }
  .head { display: flex; justify-content: space-between; align-items: center; }
  .page-title { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; }
  .badge { background: #EFF6FF; color: #2563EB; padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 600; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; }
  .kpi { background: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 14px; padding: 18px; }
  .kpi-label { font-size: 12px; color: #64748B; }
  .kpi-val { font-size: 26px; font-weight: 700; margin-top: 6px; }
  .kpi-sub { font-size: 11.5px; color: #10B981; margin-top: 6px; font-weight: 600; }
  .panel { background: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 16px; padding: 22px; }
  .bars { display: grid; grid-template-columns: repeat(7, 1fr); gap: 16px; align-items: end; height: 180px; margin-top: 20px; }
  .bar-col { display: flex; flex-direction: column; align-items: center; gap: 8px; height: 100%; justify-content: flex-end; }
  .bar { width: 100%; max-width: 44px; border-radius: 10px 10px 4px 4px; background: linear-gradient(180deg, #2563EB 0%, #60A5FA 100%); }
  .bar-lbl { font-size: 11px; color: #64748B; }
</style>
</head>
<body>
  <aside class="sidebar">
    <div class="logo">3pace Analytics</div>
    <div class="menu-item active">总览仪表盘</div>
    <div class="menu-item">实时流量分析</div>
    <div class="menu-item">AI 节点性能</div>
    <div class="menu-item">转化漏斗</div>
    <div class="menu-item">导出报表</div>
  </aside>
  <main class="main">
    <div class="head">
      <h1 class="page-title">核心增长与效能工作台</h1>
      <span class="badge">本周自动更新 · 实时</span>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="kpi-label">周活跃工作区</div><div class="kpi-val">18,420</div><div class="kpi-sub">+16.8% 环比</div></div>
      <div class="kpi"><div class="kpi-label">设计稿转码率</div><div class="kpi-val">92.4%</div><div class="kpi-sub">+4.2% 环比</div></div>
      <div class="kpi"><div class="kpi-label">平均渲染耗时</div><div class="kpi-val">1.8s</div><div class="kpi-sub">-28.0% 优化</div></div>
      <div class="kpi"><div class="kpi-label">团队留存率</div><div class="kpi-val">88.9%</div><div class="kpi-sub">+3.1% 环比</div></div>
    </div>
    <div class="panel">
      <div style="font-size:15px;font-weight:650;">每日协作吞吐分布</div>
      <div class="bars">
        <div class="bar-col"><div class="bar" style="height:48%;"></div><span class="bar-lbl">周一</span></div>
        <div class="bar-col"><div class="bar" style="height:66%;"></div><span class="bar-lbl">周二</span></div>
        <div class="bar-col"><div class="bar" style="height:58%;"></div><span class="bar-lbl">周三</span></div>
        <div class="bar-col"><div class="bar" style="height:82%;"></div><span class="bar-lbl">周四</span></div>
        <div class="bar-col"><div class="bar" style="height:95%;"></div><span class="bar-lbl">周五</span></div>
        <div class="bar-col"><div class="bar" style="height:71%;"></div><span class="bar-lbl">周六</span></div>
        <div class="bar-col"><div class="bar" style="height:86%;"></div><span class="bar-lbl">周日</span></div>
      </div>
    </div>
  </main>
</body>
</html>`,
  },
];

function rgbToHex(raw: string): string {
  const s = (raw || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(s);
  if (!m) return "#000000";
  if (m[4] !== undefined && Number(m[4]) === 0) return "";
  const hex = (n: string) => Math.max(0, Math.min(255, Number(n) || 0)).toString(16).padStart(2, "0");
  return `#${hex(m[1]!)}${hex(m[2]!)}${hex(m[3]!)}`;
}

function buildInspectorScript(channelId: string, initialMode: "inspect" | "interact"): string {
  const safeId = JSON.stringify(channelId);
  const safeMode = JSON.stringify(initialMode);
  return `<script data-tp-inspector="1">
(function() {
  var cid = ${safeId};
  var mode = ${safeMode};
  var hoverBox = document.createElement("div");
  hoverBox.id = "__tp-design-hover";
  hoverBox.style.cssText = "position:fixed;pointer-events:none;z-index:2147483645;border:1px dashed rgba(10,132,255,0.75);border-radius:3px;display:none;transition:all 40ms ease;";

  var selectBox = document.createElement("div");
  selectBox.id = "__tp-design-select";
  selectBox.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #0A84FF;box-shadow:0 0 0 1px rgba(255,255,255,0.85);border-radius:3px;display:none;";

  var badge = document.createElement("div");
  badge.style.cssText = "position:absolute;top:-22px;left:-2px;background:#0A84FF;color:#fff;font-family:-apple-system,BlinkMacSystemFont,monospace;font-size:10px;font-weight:600;padding:2px 6px;border-radius:4px;white-space:nowrap;line-height:1.3;";
  selectBox.appendChild(badge);

  function mountOverlays() {
    if (!document.body) return;
    if (!hoverBox.parentNode) document.body.appendChild(hoverBox);
    if (!selectBox.parentNode) document.body.appendChild(selectBox);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountOverlays);
  } else {
    mountOverlays();
  }

  function isOverlay(el) {
    return !el || el === hoverBox || el === selectBox || el === badge || el.hasAttribute && el.hasAttribute("data-tp-inspector");
  }

  function realChildren(parent) {
    var out = [];
    for (var i = 0; i < parent.children.length; i++) {
      var ch = parent.children[i];
      if (!isOverlay(ch)) out.push(ch);
    }
    return out;
  }

  function getPath(el) {
    var path = [];
    var cur = el;
    while (cur && cur !== document.body && cur.parentElement) {
      var siblings = realChildren(cur.parentElement);
      var idx = siblings.indexOf(cur);
      if (idx < 0) return null;
      path.unshift(idx);
      cur = cur.parentElement;
    }
    return cur === document.body ? path : null;
  }

  function resolvePath(path) {
    var cur = document.body;
    for (var i = 0; i < path.length; i++) {
      if (!cur) return null;
      var kids = realChildren(cur);
      cur = kids[path[i]] || null;
    }
    return cur;
  }

  var selectedEl = null;

  function positionBox(box, el) {
    if (!el || !el.getBoundingClientRect) { box.style.display = "none"; return; }
    var r = el.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
  }

  function reportSelection(el) {
    var path = getPath(el);
    if (!path) return;
    selectedEl = el;
    badge.textContent = "<" + el.tagName.toLowerCase() + ">" + (el.className && typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/)[0] : "");
    positionBox(selectBox, el);
    var cs = window.getComputedStyle(el);
    var hasChildElements = realChildren(el).length > 0;
    window.parent.postMessage({
      __tpDesignSelect: true,
      channelId: cid,
      selection: {
        path: path,
        tagName: el.tagName.toLowerCase(),
        text: hasChildElements ? "" : (el.textContent || ""),
        isLeafText: !hasChildElements,
        color: cs.color || "",
        backgroundColor: cs.backgroundColor || "",
        fontSize: cs.fontSize || "",
        padding: cs.padding || "",
        borderRadius: cs.borderRadius || "",
        className: typeof el.className === "string" ? el.className : ""
      }
    }, "*");
  }

  document.addEventListener("mousemove", function(e) {
    if (mode !== "inspect") {
      hoverBox.style.display = "none";
      return;
    }
    mountOverlays();
    var target = e.target;
    if (!target || isOverlay(target) || target === document.body || target === document.documentElement) {
      hoverBox.style.display = "none";
      return;
    }
    if (target === selectedEl) {
      hoverBox.style.display = "none";
      return;
    }
    positionBox(hoverBox, target);
  }, true);

  document.addEventListener("mouseleave", function() {
    hoverBox.style.display = "none";
  }, true);

  document.addEventListener("click", function(e) {
    if (mode !== "inspect") return;
    mountOverlays();
    var target = e.target;
    if (!target || isOverlay(target) || target === document.documentElement) return;
    e.preventDefault();
    e.stopPropagation();
    if (target === document.body) {
      selectedEl = null;
      selectBox.style.display = "none";
      window.parent.postMessage({ __tpDesignSelect: true, channelId: cid, selection: null }, "*");
      return;
    }
    reportSelection(target);
  }, true);

  window.addEventListener("scroll", function() {
    if (mode === "inspect" && selectedEl) positionBox(selectBox, selectedEl);
  }, true);

  window.addEventListener("message", function(ev) {
    var msg = ev.data;
    if (!msg || msg.channelId !== cid) return;
    if (msg.__tpDesignMode) {
      mode = msg.mode === "interact" ? "interact" : "inspect";
      if (mode !== "inspect") {
        hoverBox.style.display = "none";
        selectBox.style.display = "none";
      } else if (selectedEl) {
        positionBox(selectBox, selectedEl);
      }
      return;
    }
    if (!msg.__tpDesignPatch) return;
    var el = resolvePath(msg.path || []);
    if (!el) return;
    var p = msg.patch || {};
    if (typeof p.text === "string" && realChildren(el).length === 0) el.textContent = p.text;
    if (typeof p.color === "string") el.style.color = p.color;
    if (typeof p.backgroundColor === "string") el.style.backgroundColor = p.backgroundColor;
    if (typeof p.fontSize === "string") el.style.fontSize = p.fontSize;
    if (typeof p.padding === "string") el.style.padding = p.padding;
    if (typeof p.borderRadius === "string") el.style.borderRadius = p.borderRadius;
    if (typeof p.className === "string") el.className = p.className;
    if (mode === "inspect") positionBox(selectBox, el);
  });
})();
</script>`;
}

function injectInspectorIntoHtml(
  cleanHtml: string,
  channelId: string,
  initialMode: "inspect" | "interact",
): string {
  const script = buildInspectorScript(channelId, initialMode);
  const trimmed = cleanHtml.trim();
  if (!trimmed) {
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/></head><body style="margin:0;padding:48px;font-family:-apple-system,sans-serif;color:#64748B;">空画布 — 点击顶部模板快速创建 UI 设计稿${script}</body></html>`;
  }
  if (/<\/body>/i.test(trimmed)) {
    return trimmed.replace(/<\/body>/i, `${script}\n</body>`);
  }
  if (/<\/html>/i.test(trimmed)) {
    return trimmed.replace(/<\/html>/i, `${script}\n</html>`);
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/></head><body>${trimmed}${script}</body></html>`;
}

function applyPatchToCleanHtml(cleanHtml: string, path: number[], patch: ElementPatch): string {
  try {
    const parser = new DOMParser();
    const parsed = parser.parseFromString(cleanHtml, "text/html");
    let cur: Element | null = parsed.body;
    for (const idx of path) {
      if (!cur) break;
      const kids: Element[] = Array.from(cur.children).filter(
        (ch) => !(ch instanceof HTMLElement && (ch.hasAttribute("data-tp-inspector") || ch.id.startsWith("__tp-design-"))),
      );
      cur = kids[idx] ?? null;
    }
    if (!cur || !(cur instanceof HTMLElement)) return cleanHtml;

    if (typeof patch.text === "string" && cur.children.length === 0) {
      cur.textContent = patch.text;
    }
    if (typeof patch.color === "string") cur.style.color = patch.color;
    if (typeof patch.backgroundColor === "string") cur.style.backgroundColor = patch.backgroundColor;
    if (typeof patch.fontSize === "string") cur.style.fontSize = patch.fontSize;
    if (typeof patch.padding === "string") cur.style.padding = patch.padding;
    if (typeof patch.borderRadius === "string") cur.style.borderRadius = patch.borderRadius;
    if (typeof patch.className === "string") {
      if (patch.className.trim()) cur.className = patch.className;
      else cur.removeAttribute("class");
    }

    // Strip any accidental inspector scripts/overlays
    parsed.querySelectorAll("[data-tp-inspector], #__tp-design-hover, #__tp-design-select").forEach((n) => n.remove());
    const hasDoctype = /<!doctype\s+html/i.test(cleanHtml);
    const serialized = parsed.documentElement.outerHTML;
    return hasDoctype ? `<!DOCTYPE html>\n${serialized}` : serialized;
  } catch {
    return cleanHtml;
  }
}

function getInitialDesignHtml(rawContent: string): string {
  if (rawContent && /<[a-z][\s\S]*>/i.test(rawContent)) {
    return rawContent;
  }
  return UI_DESIGN_TEMPLATES[0]!.html;
}

export function UiDesignCanvas({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const [html, setHtml] = useState<string>(() => getInitialDesignHtml(doc.content));
  const [iframeHtml, setIframeHtml] = useState<string>(() => getInitialDesignHtml(doc.content));
  const [viewMode, setViewMode] = useState<DesignViewMode>("canvas");
  const [viewport, setViewport] = useState<ViewportId>("desktop");
  const [zoom, setZoom] = useState<ZoomPreset>(75);
  const [interactionMode, setInteractionMode] = useState<"inspect" | "interact">("inspect");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [selected, setSelected] = useState<InspectedElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving">("saved");
  const [pendingTemplate, setPendingTemplate] = useState<(typeof UI_DESIGN_TEMPLATES)[number] | null>(null);
  const [historyState, setHistoryState] = useState<{ past: string[]; future: string[] }>({
    past: [],
    future: [],
  });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const interactionModeRef = useRef(interactionMode);
  interactionModeRef.current = interactionMode;
  const docIdRef = useRef(doc.id);
  const htmlRef = useRef(html);
  htmlRef.current = html;
  const lastCommittedRef = useRef(doc.content);
  const saveTimerRef = useRef<number | null>(null);
  const codeReloadTimerRef = useRef<number | null>(null);

  const channelId = useMemo(() => `design-${doc.id}`, [doc.id]);

  // Sync interactionMode into iframe live without reloading srcDoc
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { __tpDesignMode: true, channelId, mode: interactionMode },
      "*",
    );
    if (interactionMode === "interact") {
      setSelected(null);
    }
  }, [interactionMode, channelId]);

  useEffect(() => {
    setDocsSelectionLabel(
      selected ? `元素 <${selected.tagName}>` : `UI 画布 · ${VIEWPORTS[viewport].label}`,
    );
  }, [selected, viewport, setDocsSelectionLabel]);

  // Sync on doc switch or external update
  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (!readOnly) {
          void updateDocOptimistic(docIdRef.current, { content: htmlRef.current });
        }
      }
      docIdRef.current = doc.id;
      lastCommittedRef.current = doc.content;
      const next = getInitialDesignHtml(doc.content);
      setHtml(next);
      setIframeHtml(next);
      setSelected(null);
      setHistoryState({ past: [], future: [] });
      setPendingTemplate(null);
      setSaveStatus("saved");
      return;
    }
    if (doc.content !== lastCommittedRef.current && saveTimerRef.current === null) {
      lastCommittedRef.current = doc.content;
      const next = getInitialDesignHtml(doc.content);
      setHtml(next);
      setIframeHtml(next);
      setSelected(null);
    }
  }, [doc.id, doc.content, readOnly, updateDocOptimistic]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (!readOnly) {
          void updateDocOptimistic(docIdRef.current, { content: htmlRef.current });
        }
      }
      if (codeReloadTimerRef.current !== null) {
        window.clearTimeout(codeReloadTimerRef.current);
        codeReloadTimerRef.current = null;
      }
    };
  }, [readOnly, updateDocOptimistic]);

  // Listen for Click-to-Inspect postMessages from preview iframe
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { __tpDesignSelect?: boolean; channelId?: string; selection?: InspectedElement | null }
        | undefined;
      if (!msg || !msg.__tpDesignSelect || msg.channelId !== channelId) return;
      if (!msg.selection) {
        setSelected(null);
        return;
      }
      setSelected({
        ...msg.selection,
        color: rgbToHex(msg.selection.color) || msg.selection.color,
        backgroundColor: rgbToHex(msg.selection.backgroundColor),
      });
      setInspectorOpen(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [channelId]);

  const schedulePersistHtml = useCallback(
    (nextHtml: string) => {
      if (readOnly) return;
      lastCommittedRef.current = nextHtml;
      setSaveStatus("saving");
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      const targetId = doc.id;
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void updateDocOptimistic(targetId, { content: nextHtml });
        setSaveStatus("saved");
      }, 240);
    },
    [doc.id, readOnly, updateDocOptimistic],
  );

  const pushHistory = useCallback((prevHtml: string) => {
    setHistoryState((h) => {
      if (h.past[h.past.length - 1] === prevHtml) return h;
      return { past: [...h.past.slice(-49), prevHtml], future: [] };
    });
  }, []);

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.past.length === 0) return h;
      const prev = h.past[h.past.length - 1]!;
      const cur = htmlRef.current;
      setHtml(prev);
      htmlRef.current = prev;
      setIframeHtml(prev);
      setSelected(null);
      schedulePersistHtml(prev);
      return { past: h.past.slice(0, -1), future: [cur, ...h.future.slice(0, 49)] };
    });
  }, [readOnly, schedulePersistHtml]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0]!;
      const cur = htmlRef.current;
      setHtml(next);
      htmlRef.current = next;
      setIframeHtml(next);
      setSelected(null);
      schedulePersistHtml(next);
      return { past: [...h.past.slice(-49), cur], future: h.future.slice(1) };
    });
  }, [readOnly, schedulePersistHtml]);

  // Scoped ⌘Z / ⇧⌘Z Undo/Redo inside UiDesignCanvas
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (readOnly) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== "z") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) return;
      if (containerRef.current && target && !containerRef.current.contains(target) && target !== document.body) {
        return;
      }
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [readOnly, handleUndo, handleRedo]);

  const handleSourceEdit = (nextHtml: string) => {
    pushHistory(htmlRef.current);
    setHtml(nextHtml);
    htmlRef.current = nextHtml;
    schedulePersistHtml(nextHtml);
    if (codeReloadTimerRef.current !== null) window.clearTimeout(codeReloadTimerRef.current);
    codeReloadTimerRef.current = window.setTimeout(() => {
      codeReloadTimerRef.current = null;
      setIframeHtml(nextHtml);
      setSelected(null);
    }, 260);
  };

  const applyTemplateNow = (tpl: (typeof UI_DESIGN_TEMPLATES)[number]) => {
    if (readOnly) return;
    pushHistory(htmlRef.current);
    setViewport(tpl.viewport);
    setZoom(tpl.viewport === "mobile" ? 100 : 75);
    setHtml(tpl.html);
    htmlRef.current = tpl.html;
    setIframeHtml(tpl.html);
    setSelected(null);
    setPendingTemplate(null);
    schedulePersistHtml(tpl.html);
  };

  const handleApplyTemplate = (tpl: (typeof UI_DESIGN_TEMPLATES)[number]) => {
    if (readOnly) return;
    if (htmlRef.current.trim() && htmlRef.current.trim() !== tpl.html.trim()) {
      setPendingTemplate(tpl);
      return;
    }
    applyTemplateNow(tpl);
  };

  const handleInspectorPatch = (patch: ElementPatch) => {
    if (readOnly || !selected) return;
    pushHistory(htmlRef.current);
    setSelected((prev) => (prev ? { ...prev, ...patch } : prev));
    // Live-patch inside the iframe without reloading srcdoc
    iframeRef.current?.contentWindow?.postMessage(
      { __tpDesignPatch: true, channelId, path: selected.path, patch },
      "*",
    );
    // Sync clean HTML back to state & persistence
    const patchedHtml = applyPatchToCleanHtml(htmlRef.current, selected.path, patch);
    setHtml(patchedHtml);
    htmlRef.current = patchedHtml;
    schedulePersistHtml(patchedHtml);
  };

  const handleCopyCleanHtml = async () => {
    try {
      await navigator.clipboard.writeText(html);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const srcDoc = useMemo(
    () => injectInspectorIntoHtml(iframeHtml, channelId, interactionModeRef.current),
    [iframeHtml, channelId],
  );
  const vpSpec = VIEWPORTS[viewport];
  const scale = zoom / 100;

  return (
    <div ref={containerRef} className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Top Toolbar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center gap-2">
          {/* Canvas | Split | Code Switcher */}
          <div
            className="inline-flex items-center rounded-[9px] p-0.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                { id: "canvas", label: "画布", icon: Layers },
                { id: "split", label: "分屏", icon: Columns2 },
                { id: "code", label: "源码", icon: Code2 },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = viewMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setViewMode(id)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] cursor-pointer border-0"
                  style={{
                    background: active ? "var(--bg-elevated)" : "transparent",
                    color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontWeight: active ? 600 : 450,
                    boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                  }}
                >
                  <Icon size={13} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Viewport Presets */}
          {viewMode !== "code" ? (
            <>
              <div
                className="inline-flex items-center rounded-[9px] p-0.5"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                {(
                  [
                    { id: "desktop", label: "1440", icon: Monitor },
                    { id: "tablet", label: "768", icon: Tablet },
                    { id: "mobile", label: "390", icon: Smartphone },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = viewport === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setViewport(id)}
                      className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] cursor-pointer border-0"
                      style={{
                        background: active ? "var(--bg-elevated)" : "transparent",
                        color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                        fontWeight: active ? 600 : 450,
                      }}
                    >
                      <Icon size={12.5} />
                      <span className="tp-tabular">{label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Zoom Presets */}
              <div
                className="inline-flex items-center rounded-[9px] p-0.5"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                {ZOOM_PRESETS.map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setZoom(z)}
                    className="tp-tabular h-7 rounded-[7px] px-2 text-[11px] cursor-pointer border-0"
                    style={{
                      background: zoom === z ? "var(--bg-elevated)" : "transparent",
                      color: zoom === z ? "var(--ink-primary)" : "var(--ink-tertiary)",
                      fontWeight: zoom === z ? 600 : 450,
                    }}
                  >
                    {z}%
                  </button>
                ))}
              </div>

              {/* Interaction Mode: 交互预览 | 点选检查 */}
              <div
                className="inline-flex items-center rounded-[9px] p-0.5"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => setInteractionMode("interact")}
                  title="交互预览：正常点击画布内的按钮和链接"
                  className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] cursor-pointer border-0"
                  style={{
                    background: interactionMode === "interact" ? "var(--bg-elevated)" : "transparent",
                    color: interactionMode === "interact" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontWeight: interactionMode === "interact" ? 600 : 450,
                  }}
                >
                  <Hand size={12} />
                  <span>交互预览</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInteractionMode("inspect")}
                  title="点选检查：点击任意元素检查并微调样式"
                  className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] cursor-pointer border-0"
                  style={{
                    background: interactionMode === "inspect" ? "var(--bg-elevated)" : "transparent",
                    color: interactionMode === "inspect" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontWeight: interactionMode === "inspect" ? 600 : 450,
                  }}
                >
                  <MousePointerClick size={12} />
                  <span>点选检查</span>
                </button>
              </div>
            </>
          ) : null}

          {/* Undo / Redo + Save Status Badge */}
          {!readOnly ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="撤销 (⌘Z)"
                disabled={historyState.past.length === 0}
                onClick={handleUndo}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-subtle)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <Undo2 size={13} />
              </button>
              <button
                type="button"
                title="重做 (⇧⌘Z)"
                disabled={historyState.future.length === 0}
                onClick={handleRedo}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-subtle)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <Redo2 size={13} />
              </button>
              <span
                className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                style={{
                  background: saveStatus === "saving" ? "rgba(37,99,235,0.12)" : "var(--bg-subtle)",
                  color: saveStatus === "saving" ? "#2563EB" : "var(--ink-muted)",
                }}
              >
                {saveStatus === "saving" ? "保存中…" : "已保存"}
              </span>
            </div>
          ) : null}
        </div>

        {/* Templates + Copy Clean HTML + Inspector Toggle */}
        <div className="flex flex-wrap items-center gap-1.5">
          {!readOnly ? (
            <div className="flex items-center gap-1">
              <span className="inline-flex items-center gap-1 text-[11px] mr-0.5" style={{ color: "var(--ink-muted)" }}>
                <Sparkles size={11.5} /> 模板:
              </span>
              {UI_DESIGN_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => handleApplyTemplate(tpl)}
                  className="tp-press inline-flex h-7 items-center rounded-[7px] px-2 text-[11.5px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-secondary)",
                    fontWeight: 500,
                  }}
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          ) : null}

          <span className="mx-0.5 h-3.5 w-[0.5px]" style={{ background: "var(--edge-hairline)" }} />

          <button
            type="button"
            onClick={() => void handleCopyCleanHtml()}
            className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] font-medium cursor-pointer border-0"
            style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "已复制干净代码" : "复制干净 HTML/CSS"}</span>
          </button>

          {viewMode !== "code" ? (
            <button
              type="button"
              title={inspectorOpen ? "隐藏样式检查器" : "展开样式检查器"}
              onClick={() => setInspectorOpen((v) => !v)}
              className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] cursor-pointer"
              style={{
                background: inspectorOpen ? "var(--bg-elevated)" : "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                color: inspectorOpen ? "var(--ink-primary)" : "var(--ink-tertiary)",
              }}
            >
              <PanelRight size={13} />
              <span>检查器</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Inline Template Overwrite Confirmation */}
      {pendingTemplate ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 text-[12px]"
          style={{
            background: "rgba(245,158,11,0.12)",
            borderBottom: "0.5px solid var(--edge-hairline)",
            color: "var(--ink-primary)",
          }}
        >
          <span>
            应用模板「<strong>{pendingTemplate.label}</strong>」将覆盖当前画布 HTML（可随时 ⌘Z 撤销），确认替换吗？
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => applyTemplateNow(pendingTemplate)}
              className="rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium text-white cursor-pointer border-0"
              style={{ background: "#D97706" }}
            >
              确认替换
            </button>
            <button
              type="button"
              onClick={() => setPendingTemplate(null)}
              className="rounded-[6px] px-2 py-1 text-[11.5px] cursor-pointer border-0 bg-transparent"
              style={{ color: "var(--ink-secondary)" }}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {/* Workspace Body */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Source Code Pane (Split or Code mode) */}
        {viewMode !== "canvas" ? (
          <div
            className={cn("flex min-h-0 flex-col", viewMode === "split" ? "w-[42%]" : "flex-1")}
            style={{
              background: "var(--bg-canvas)",
              borderRight: viewMode === "split" ? "0.5px solid var(--edge-hairline)" : undefined,
            }}
          >
            <div
              className="flex h-7 shrink-0 items-center justify-between px-3 text-[11px]"
              style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)", color: "var(--ink-muted)" }}
            >
              <span>HTML / CSS 源码（与右侧检查器双向同步）</span>
              <span className="tp-tabular">{html.split("\n").length} 行</span>
            </div>
            <textarea
              value={html}
              readOnly={readOnly}
              spellCheck={false}
              onChange={(e) => handleSourceEdit(e.target.value)}
              className="font-mono-code flex-1 w-full resize-none border-0 bg-transparent p-4 outline-none"
              style={{ fontSize: 12, lineHeight: 1.65, color: "var(--ink-primary)", tabSize: 2 }}
            />
          </div>
        ) : null}

        {/* Live Artboard Stage */}
        {viewMode !== "code" ? (
          <div
            className="flex flex-1 min-w-0 flex-col overflow-auto p-6"
            style={{
              backgroundColor: "var(--bg-subtle)",
              backgroundImage: "radial-gradient(var(--edge-strong) 0.75px, transparent 0.75px)",
              backgroundSize: "16px 16px",
            }}
          >
            <div className="mx-auto flex flex-col items-center">
              {/* Artboard Dimensions Label */}
              <div
                className="mb-2.5 flex items-center gap-2 rounded-full px-3 py-1 text-[11px]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <span className="font-medium">{vpSpec.label}</span>
                <span style={{ color: "var(--ink-muted)" }}>·</span>
                <span className="tp-tabular">{zoom}%</span>
                <span style={{ color: "var(--ink-muted)" }}>·</span>
                <span style={{ color: "var(--ink-tertiary)" }}>
                  {interactionMode === "interact" ? "交互预览模式 · 可自由点击画布元素" : "点选检查模式 · 点击画布任意元素检查样式"}
                </span>
              </div>

              {/* Scaled Wrapper preserving exact scrollable bounding box */}
              <div
                style={{
                  width: Math.round(vpSpec.width * scale),
                  height: Math.round(vpSpec.minHeight * scale),
                  position: "relative",
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    width: vpSpec.width,
                    height: vpSpec.minHeight,
                    transform: `scale(${scale})`,
                    transformOrigin: "top left",
                    borderRadius: viewport === "mobile" ? 32 : 14,
                    overflow: "hidden",
                    background: "#FFFFFF",
                    border: "1px solid var(--edge-strong)",
                    boxShadow: "0 20px 50px rgba(15, 23, 42, 0.14)",
                  }}
                >
                  <iframe
                    ref={iframeRef}
                    title={`ui-design-canvas-${doc.id}`}
                    sandbox="allow-scripts"
                    srcDoc={srcDoc}
                    className="h-full w-full border-0 bg-white"
                  />
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Right Click-to-Inspect Visual Style Inspector */}
        {viewMode !== "code" && inspectorOpen ? (
          <aside
            className="flex w-[280px] shrink-0 flex-col overflow-y-auto"
            style={{ background: "var(--bg-panel)", borderLeft: "0.5px solid var(--edge-hairline)" }}
          >
            <div
              className="flex h-10 shrink-0 items-center justify-between px-3.5"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <span className="text-[12px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                视觉样式检查器
              </span>
              {selected ? (
                <span
                  className="font-mono-code rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
                  style={{ background: "rgba(10,132,255,0.14)", color: "#0A84FF" }}
                >
                  &lt;{selected.tagName}&gt;
                </span>
              ) : null}
            </div>

            {!selected ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center">
                <div
                  className="flex h-10 w-10 items-center justify-center rounded-full"
                  style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
                >
                  <MousePointerClick size={18} />
                </div>
                <div className="text-[12.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
                  点击画布任意元素
                </div>
                <p className="m-0 text-[11.5px] leading-relaxed" style={{ color: "var(--ink-tertiary)" }}>
                  选中后将高亮蓝色选框，可在此实时修改文字、配色、字号、内边距、圆角和 Class 并自动回写 HTML 源码。
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-4 p-3.5">
                {/* Text Content */}
                {selected.isLeafText ? (
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[11px] font-semibold" style={{ color: "var(--ink-tertiary)" }}>
                      文本内容
                    </label>
                    <textarea
                      rows={2}
                      disabled={readOnly}
                      value={selected.text}
                      onChange={(e) => handleInspectorPatch({ text: e.target.value })}
                      className="tp-input w-full resize-none px-2.5 py-1.5 text-[12px]"
                    />
                  </div>
                ) : null}

                {/* Colors */}
                <div className="flex flex-col gap-2.5">
                  <div className="text-[11px] font-semibold" style={{ color: "var(--ink-tertiary)" }}>
                    色彩 (Colors)
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px]" style={{ color: "var(--ink-secondary)" }}>
                      文字颜色
                    </span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="color"
                        disabled={readOnly}
                        value={/^#[0-9a-fA-F]{6}$/.test(selected.color) ? selected.color : "#0f172a"}
                        onChange={(e) => handleInspectorPatch({ color: e.target.value })}
                        className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                      />
                      <input
                        type="text"
                        disabled={readOnly}
                        value={selected.color}
                        onChange={(e) => handleInspectorPatch({ color: e.target.value })}
                        className="tp-input font-mono-code h-7 w-[108px] px-2 text-[11.5px]"
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px]" style={{ color: "var(--ink-secondary)" }}>
                      背景填充
                    </span>
                    <div className="flex items-center gap-1.5">
                      {!selected.backgroundColor || selected.backgroundColor === "transparent" ? (
                        <span
                          className="inline-flex h-6 items-center rounded px-1.5 text-[10px] font-medium"
                          style={{
                            background: "repeating-conic-gradient(#e2e8f0 0% 25%, #ffffff 0% 50%) 50% / 8px 8px",
                            border: "0.5px solid var(--edge-strong)",
                            color: "#334155",
                          }}
                          title="当前背景为透明 (rgba 0)"
                        >
                          透明
                        </span>
                      ) : null}
                      <input
                        type="color"
                        disabled={readOnly}
                        title={
                          !selected.backgroundColor || selected.backgroundColor === "transparent"
                            ? "选择背景填充色"
                            : selected.backgroundColor
                        }
                        value={/^#[0-9a-fA-F]{6}$/.test(selected.backgroundColor) ? selected.backgroundColor : "#ffffff"}
                        onChange={(e) => handleInspectorPatch({ backgroundColor: e.target.value })}
                        className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                      />
                      <input
                        type="text"
                        disabled={readOnly}
                        value={selected.backgroundColor}
                        placeholder="透明"
                        onChange={(e) => handleInspectorPatch({ backgroundColor: e.target.value })}
                        className="tp-input font-mono-code h-7 w-[92px] px-2 text-[11.5px]"
                      />
                    </div>
                  </div>
                </div>

                {/* Typography & Spacing */}
                <div className="flex flex-col gap-2.5 pt-2" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                  <div className="text-[11px] font-semibold" style={{ color: "var(--ink-tertiary)" }}>
                    排版与盒模型
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                        字号 (fontSize)
                      </span>
                      <input
                        type="text"
                        disabled={readOnly}
                        value={selected.fontSize}
                        onChange={(e) => handleInspectorPatch({ fontSize: e.target.value })}
                        className="tp-input font-mono-code h-7 px-2 text-[11.5px]"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                        圆角 (radius)
                      </span>
                      <input
                        type="text"
                        disabled={readOnly}
                        value={selected.borderRadius}
                        onChange={(e) => handleInspectorPatch({ borderRadius: e.target.value })}
                        className="tp-input font-mono-code h-7 px-2 text-[11.5px]"
                      />
                    </label>
                  </div>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      内边距 (padding)
                    </span>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={selected.padding}
                      onChange={(e) => handleInspectorPatch({ padding: e.target.value })}
                      className="tp-input font-mono-code h-7 px-2 text-[11.5px]"
                    />
                  </label>
                </div>

                {/* Class Name */}
                <div className="flex flex-col gap-1.5 pt-2" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                  <label className="text-[11px] font-semibold" style={{ color: "var(--ink-tertiary)" }}>
                    CSS 类名 (className)
                  </label>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={selected.className}
                    placeholder="如 btn-primary card"
                    onChange={(e) => handleInspectorPatch({ className: e.target.value })}
                    className="tp-input font-mono-code h-7 px-2 text-[11.5px]"
                  />
                </div>
              </div>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
