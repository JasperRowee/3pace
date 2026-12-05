import type { DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Check,
  Code2,
  Columns2,
  Copy,
  Eye,
  Monitor,
  Play,
  Redo2,
  RotateCcw,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

type ViewMode = "preview" | "split" | "code";
type ViewportPreset = "desktop" | "mobile";

interface ConsoleEntry {
  id: string;
  level: "log" | "info" | "warn" | "error";
  text: string;
  time: string;
}

interface DemoTemplate {
  id: string;
  label: string;
  subtitle: string;
  code: string;
}

export const CODE_DEMO_TEMPLATES: DemoTemplate[] = [
  {
    id: "dashboard",
    label: "交互式数据大屏",
    subtitle: "实时 KPI + 动态图表 + 筛选切换",
    code: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>交互式数据大屏</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif;
    background: #090C12;
    color: #F8FAFC;
    min-height: 100vh;
    padding: 24px;
  }
  .shell { max-width: 1040px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
  .top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; }
  .title { font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
  .sub { font-size: 12px; color: #94A3B8; margin-top: 3px; }
  .tabs { display: inline-flex; background: #131823; border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 3px; gap: 2px; }
  .tab { border: 0; background: transparent; color: #94A3B8; font-size: 12px; padding: 6px 12px; border-radius: 7px; cursor: pointer; transition: all .15s; }
  .tab.active { background: #2563EB; color: #fff; font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
  .card {
    background: linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.02));
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 14px;
    padding: 16px;
  }
  .label { font-size: 12px; color: #94A3B8; }
  .metric { font-size: 28px; font-weight: 700; margin-top: 6px; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
  .delta { display: inline-block; margin-top: 6px; font-size: 11px; padding: 2px 8px; border-radius: 999px; background: rgba(16,185,129,0.16); color: #34D399; }
  .chart-card { padding: 18px; }
  .chart-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
  canvas { width: 100%; height: 220px; display: block; }
  .btn {
    border: 1px solid rgba(255,255,255,0.14);
    background: rgba(255,255,255,0.06);
    color: #E2E8F0;
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 12px;
    cursor: pointer;
  }
  .btn:hover { background: rgba(255,255,255,0.12); }
</style>
</head>
<body>
  <div class="shell">
    <div class="top">
      <div>
        <div class="title">3pace 实时业务脉冲大屏</div>
        <div class="sub">多节点协作吞吐 · 点击周期切换或触发实时采样</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <div class="tabs" id="rangeTabs">
          <button class="tab active" data-range="7d">近 7 天</button>
          <button class="tab" data-range="30d">近 30 天</button>
          <button class="tab" data-range="90d">季度</button>
        </div>
        <button class="btn" id="pulseBtn">模拟实时峰值</button>
      </div>
    </div>

    <div class="grid" id="kpiGrid"></div>

    <div class="card chart-card">
      <div class="chart-head">
        <div>
          <div style="font-size:14px;font-weight:600;">协同任务完成趋势</div>
          <div style="font-size:11.5px;color:#94A3B8;margin-top:2px;">Canvas 实时曲线渲染 · 悬停或点击顶部切换</div>
        </div>
        <span id="liveBadge" style="font-size:11px;color:#60A5FA;">● Live 60fps</span>
      </div>
      <canvas id="trendCanvas" width="960" height="240"></canvas>
    </div>
  </div>
<script>
  const DATASETS = {
    "7d": { kpis: [["活跃节点", "1,284", "+14.2%"], ["AI 协同任务", "8,942", "+28.6%"], ["平均响应", "142ms", "-18.4%"], ["满意度", "99.2%", "+0.6%"]], points: [42, 58, 51, 69, 76, 84, 92] },
    "30d": { kpis: [["活跃节点", "4,810", "+22.1%"], ["AI 协同任务", "36,420", "+41.8%"], ["平均响应", "136ms", "-21.0%"], ["满意度", "99.4%", "+1.1%"]], points: [30, 38, 46, 52, 60, 58, 72, 81, 88, 95] },
    "90d": { kpis: [["活跃节点", "12,490", "+64.5%"], ["AI 协同任务", "118.4K", "+82.0%"], ["平均响应", "128ms", "-26.3%"], ["满意度", "99.6%", "+1.9%"]], points: [22, 29, 35, 44, 51, 64, 70, 79, 91, 98] }
  };
  let current = "7d";
  let points = [...DATASETS[current].points];

  function renderKpis() {
    const grid = document.getElementById("kpiGrid");
    grid.innerHTML = DATASETS[current].kpis.map(([label, val, delta]) =>
      \`<div class="card"><div class="label">\${label}</div><div class="metric">\${val}</div><span class="delta">\${delta}</span></div>\`
    ).join("");
  }

  function drawChart() {
    const canvas = document.getElementById("trendCanvas");
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = "rgba(148,163,184,0.12)";
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const y = (h / 5) * i;
      ctx.beginPath(); ctx.moveTo(24, y); ctx.lineTo(w - 24, y); ctx.stroke();
    }

    const padX = 36, padY = 26;
    const stepX = (w - padX * 2) / Math.max(1, points.length - 1);
    const coords = points.map((p, i) => ({
      x: padX + i * stepX,
      y: h - padY - (p / 100) * (h - padY * 2)
    }));

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "rgba(59,130,246,0.36)");
    grad.addColorStop(1, "rgba(59,130,246,0.0)");
    ctx.beginPath();
    coords.forEach((c, i) => i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y));
    ctx.lineTo(coords[coords.length - 1].x, h - padY);
    ctx.lineTo(coords[0].x, h - padY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    coords.forEach((c, i) => i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y));
    ctx.strokeStyle = "#60A5FA";
    ctx.lineWidth = 3;
    ctx.stroke();

    coords.forEach((c, i) => {
      ctx.beginPath();
      ctx.arc(c.x, c.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#EFF6FF";
      ctx.fill();
      ctx.fillStyle = "#94A3B8";
      ctx.font = "11px -apple-system, sans-serif";
      ctx.fillText(String(Math.round(points[i])), c.x - 8, c.y - 10);
    });
  }

  document.getElementById("rangeTabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-range]");
    if (!btn) return;
    current = btn.dataset.range;
    points = [...DATASETS[current].points];
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    renderKpis();
    drawChart();
    console.log("切换时间窗口:", current, "采样点数:", points.length);
  });

  document.getElementById("pulseBtn").addEventListener("click", () => {
    points = points.map((v) => Math.max(18, Math.min(98, v + Math.round((Math.random() - 0.35) * 18))));
    drawChart();
    console.log("触发实时采样刷新:", points);
  });

  renderKpis();
  drawChart();
  console.log("交互式数据大屏已初始化");
</script>
</body>
</html>`,
  },
  {
    id: "particles",
    label: "Canvas 粒子动效",
    subtitle: "鼠标交互引力场 + 色彩主题切换",
    code: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Canvas 粒子动效</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: #06080F; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; color: #F8FAFC; }
  canvas { display: block; width: 100%; height: 100%; }
  .hud {
    position: fixed; left: 18px; top: 18px; z-index: 10;
    background: rgba(15,23,42,0.72); backdrop-filter: blur(14px);
    border: 1px solid rgba(255,255,255,0.12); border-radius: 14px;
    padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; min-width: 220px;
  }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12px; color: #CBD5E1; }
  .pills { display: flex; gap: 6px; }
  .pill { border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.06); color: #E2E8F0; border-radius: 999px; padding: 4px 10px; font-size: 11px; cursor: pointer; }
  .pill.active { background: #3B82F6; border-color: #3B82F6; color: #fff; }
</style>
</head>
<body>
  <div class="hud">
    <div style="font-size:13px;font-weight:650;">引力粒子星云 · Canvas</div>
    <div style="font-size:11px;color:#94A3B8;">移动鼠标吸引粒子，点击画布释放冲击波</div>
    <div class="row">
      <span>粒子数 <strong id="countVal">90</strong></span>
      <input id="countRange" type="range" min="30" max="160" value="90" style="width:110px;" />
    </div>
    <div class="pills" id="paletteBar">
      <button class="pill active" data-palette="aurora">极光蓝</button>
      <button class="pill" data-palette="amber">琥珀金</button>
      <button class="pill" data-palette="mono">极简白</button>
    </div>
  </div>
  <canvas id="stage"></canvas>
<script>
  const PALETTES = {
    aurora: ["#60A5FA", "#818CF8", "#34D399"],
    amber: ["#FBBF24", "#FB7185", "#F97316"],
    mono: ["#FFFFFF", "#CBD5E1", "#94A3B8"]
  };
  let palette = "aurora";
  const canvas = document.getElementById("stage");
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0;
  const mouse = { x: -999, y: -999 };
  let particles = [];

  function resize() {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
  }
  function spawn(n) {
    const colors = PALETTES[palette];
    particles = Array.from({ length: n }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 1.1,
      vy: (Math.random() - 0.5) * 1.1,
      r: 1.5 + Math.random() * 2.2,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));
  }

  window.addEventListener("resize", () => { resize(); spawn(particles.length || 90); });
  window.addEventListener("mousemove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
  window.addEventListener("mouseleave", () => { mouse.x = -999; mouse.y = -999; });
  window.addEventListener("click", (e) => {
    particles.forEach((p) => {
      const dx = p.x - e.clientX, dy = p.y - e.clientY;
      const dist = Math.hypot(dx, dy) || 1;
      if (dist < 180) { p.vx += (dx / dist) * 4.5; p.vy += (dy / dist) * 4.5; }
    });
    console.log("冲击波触发 @", Math.round(e.clientX), Math.round(e.clientY));
  });

  document.getElementById("countRange").addEventListener("input", (e) => {
    const n = Number(e.target.value);
    document.getElementById("countVal").textContent = String(n);
    spawn(n);
  });
  document.getElementById("paletteBar").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-palette]");
    if (!btn) return;
    palette = btn.dataset.palette;
    document.querySelectorAll(".pill").forEach((b) => b.classList.toggle("active", b === btn));
    spawn(particles.length);
    console.log("切换粒子色彩:", palette);
  });

  function tick() {
    ctx.fillStyle = "rgba(6,8,15,0.22)";
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const dx = mouse.x - p.x, dy = mouse.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 160 && dist > 6) { p.vx += (dx / dist) * 0.08; p.vy += (dy / dist) * 0.08; }
      p.vx *= 0.985; p.vy *= 0.985;
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > w) p.vx *= -1;
      if (p.y < 0 || p.y > h) p.vy *= -1;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fillStyle = p.color; ctx.fill();
      for (let j = i + 1; j < particles.length; j++) {
        const q = particles[j];
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < 105) {
          ctx.strokeStyle = \`rgba(148,163,184,\${(1 - d / 105) * 0.25})\`;
          ctx.lineWidth = 0.8;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        }
      }
    }
    requestAnimationFrame(tick);
  }
  resize(); spawn(90); tick();
  console.log("Canvas 粒子引擎启动成功");
</script>
</body>
</html>`,
  },
  {
    id: "prototype",
    label: "产品交互原型",
    subtitle: "可点击 Apple 风格应用原型 + 状态切换",
    code: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>产品交互原型</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    background: #F5F5F7; color: #1D1D1F; min-height: 100vh;
    display: flex; align-items: center; justify-content: center; padding: 24px;
  }
  .app {
    width: 100%; max-width: 720px; background: #FFFFFF;
    border-radius: 20px; border: 1px solid rgba(0,0,0,0.08);
    box-shadow: 0 20px 50px rgba(0,0,0,0.08); overflow: hidden;
  }
  .nav {
    display: flex; align-items: center; justify-content: space-between;
    padding: 14px 20px; border-bottom: 1px solid #ECECEF; background: rgba(255,255,255,0.88);
  }
  .dots { display: flex; gap: 7px; }
  .dot { width: 11px; height: 11px; border-radius: 50%; }
  .seg { display: inline-flex; background: #F1F2F6; border-radius: 9px; padding: 2px; }
  .seg button { border: 0; background: transparent; padding: 5px 12px; font-size: 12px; border-radius: 7px; cursor: pointer; color: #6E6E73; }
  .seg button.active { background: #FFF; color: #1D1D1F; font-weight: 600; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
  .content { padding: 24px; display: flex; flex-direction: column; gap: 16px; }
  .task {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 13px 15px; border-radius: 12px; border: 1px solid #ECECEF; background: #FAFAFC;
    transition: all .15s;
  }
  .task.done { opacity: 0.55; }
  .task.done .t-title { text-decoration: line-through; }
  .check {
    width: 20px; height: 20px; border-radius: 6px; border: 1.5px solid #C7C7CC;
    display: inline-flex; align-items: center; justify-content: center; cursor: pointer; background: #fff;
  }
  .task.done .check { background: #0071E3; border-color: #0071E3; color: #fff; }
  .cta {
    border: 0; background: #1D1D1F; color: #fff; padding: 9px 16px;
    border-radius: 10px; font-size: 13px; font-weight: 600; cursor: pointer;
  }
  .cta:hover { background: #3A3A3C; }
  .input { flex: 1; border: 1px solid #DCDCE2; border-radius: 10px; padding: 9px 12px; font-size: 13px; outline: none; }
  .input:focus { border-color: #0071E3; }
  .toast {
    position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%);
    background: #1D1D1F; color: #fff; padding: 8px 16px; border-radius: 999px;
    font-size: 12px; opacity: 0; pointer-events: none; transition: opacity .2s;
  }
  .toast.show { opacity: 1; }
</style>
</head>
<body>
  <div class="app">
    <div class="nav">
      <div class="dots">
        <span class="dot" style="background:#FF5F56"></span>
        <span class="dot" style="background:#FFBD2E"></span>
        <span class="dot" style="background:#27C93F"></span>
      </div>
      <div class="seg" id="filterSeg">
        <button class="active" data-f="all">全部</button>
        <button data-f="todo">进行中</button>
        <button data-f="done">已完成</button>
      </div>
      <span id="progressText" style="font-size:12px;color:#6E6E73;font-variant-numeric:tabular-nums;"></span>
    </div>
    <div class="content">
      <form id="addForm" style="display:flex;gap:8px;">
        <input class="input" id="newInput" placeholder="输入新的原型任务并回车添加…" />
        <button class="cta" type="submit">添加</button>
      </form>
      <div id="list" style="display:flex;flex-direction:column;gap:8px;"></div>
    </div>
  </div>
  <div class="toast" id="toast"></div>
<script>
  let filter = "all";
  let items = [
    { id: 1, title: "确认首屏视觉层次与 8px 网格间距", tag: "设计", done: true },
    { id: 2, title: "联调实时预览 Sandbox 与 Console 捕获", tag: "工程", done: false },
    { id: 3, title: "输出 16:9 矢量 PDF 演示文稿", tag: "交付", done: false }
  ];
  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg; el.classList.add("show");
    clearTimeout(window.__t);
    window.__t = setTimeout(() => el.classList.remove("show"), 1600);
  }
  function render() {
    const doneCount = items.filter((i) => i.done).length;
    document.getElementById("progressText").textContent = \`\${doneCount} / \${items.length} 完成\`;
    const visible = items.filter((i) => filter === "all" || (filter === "done" ? i.done : !i.done));
    document.getElementById("list").innerHTML = visible.map((it) => \`
      <div class="task \${it.done ? "done" : ""}" data-id="\${it.id}">
        <div style="display:flex;align-items:center;gap:10px;">
          <button class="check" type="button" data-toggle="\${it.id}">\${it.done ? "✓" : ""}</button>
          <span class="t-title" style="font-size:13.5px;font-weight:500;">\${it.title}</span>
        </div>
        <span style="font-size:11px;padding:3px 9px;border-radius:999px;background:#EFEFF4;color:#6E6E73;">\${it.tag}</span>
      </div>
    \`).join("");
  }
  document.getElementById("list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-toggle]");
    if (!btn) return;
    const id = Number(btn.dataset.toggle);
    items = items.map((it) => it.id === id ? { ...it, done: !it.done } : it);
    render();
    showToast("任务状态已更新");
    console.log("切换任务状态:", id);
  });
  document.getElementById("filterSeg").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-f]");
    if (!btn) return;
    filter = btn.dataset.f;
    document.querySelectorAll("#filterSeg button").forEach((b) => b.classList.toggle("active", b === btn));
    render();
  });
  document.getElementById("addForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("newInput");
    const val = input.value.trim();
    if (!val) return;
    items.unshift({ id: Date.now(), title: val, tag: "新增", done: false });
    input.value = "";
    render();
    showToast("已添加到原型列表");
    console.log("新增交互项:", val);
  });
  render();
  console.log("产品交互原型已就绪");
</script>
</body>
</html>`,
  },
];

function buildConsoleBridgeScript(channelId: string): string {
  const safeId = JSON.stringify(channelId);
  return `<script>
(function() {
  var cid = ${safeId};
  function serialize(val) {
    if (typeof val === "string") return val;
    if (val instanceof Error) return val.stack || val.message || String(val);
    try { return JSON.stringify(val); } catch (e) { return String(val); }
  }
  function emit(level, args) {
    try {
      window.parent.postMessage({
        __tpDemoConsole: true,
        channelId: cid,
        level: level,
        text: Array.prototype.slice.call(args).map(serialize).join(" ")
      }, "*");
    } catch (e) {}
  }
  ["log", "info", "warn", "error"].forEach(function(lv) {
    var orig = console[lv];
    console[lv] = function() {
      emit(lv, arguments);
      if (typeof orig === "function") {
        try { orig.apply(console, arguments); } catch (e) {}
      }
    };
  });
  window.addEventListener("error", function(ev) {
    emit("error", [ev.message || "Runtime Error", ev.lineno ? "(line " + ev.lineno + ")" : ""]);
  });
  window.addEventListener("unhandledrejection", function(ev) {
    emit("error", ["Unhandled Promise Rejection:", ev.reason]);
  });
})();
</script>`;
}

function buildSandboxSrcDoc(rawCode: string, channelId: string): string {
  const code = rawCode.trim();
  const bridge = buildConsoleBridgeScript(channelId);
  if (!code) {
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/>${bridge}<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#64748B;background:#F8FAFC;font-size:13px;}</style></head><body>输入 HTML / CSS / JS / SVG / Canvas 代码或选择一个起步模板</body></html>`;
  }

  const looksLikeFullHtml = /<!doctype\s+html/i.test(code) || /<html[\s>]/i.test(code);
  if (looksLikeFullHtml) {
    if (/<head[\s>]/i.test(code)) {
      return code.replace(/<head([^>]*)>/i, `<head$1>${bridge}`);
    }
    return `${bridge}\n${code}`;
  }

  const looksLikeHtmlOrSvg = /<\s*(div|section|main|header|canvas|svg|style|button|h[1-6]|p|ul|table|form|script)[\s>]/i.test(code);
  if (looksLikeHtmlOrSvg) {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${bridge}
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif; color: #0F172A; background: #FFFFFF; }
</style>
</head>
<body>
${code}
</body>
</html>`;
  }

  // Plain JS / TS / React single-file snippet fallback runner
  const cleanedJs = code
    .replace(/^\s*export\s+default\s+/gm, "const __defaultExport = ")
    .replace(/^\s*export\s+/gm, "")
    .replace(/:\s*(string|number|boolean|void|any|unknown)\b/g, "");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${bridge}
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; background: #F8FAFC; color: #0F172A; }
  .card { background: #fff; border: 1px solid #E2E8F0; border-radius: 14px; padding: 18px 20px; max-width: 680px; margin: 0 auto; box-shadow: 0 4px 16px rgba(15,23,42,0.04); }
  .badge { display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #EFF6FF; color: #2563EB; font-weight: 600; margin-bottom: 10px; }
  #root { margin-top: 8px; font-size: 13.5px; line-height: 1.6; }
  pre { margin: 10px 0 0; padding: 10px 12px; border-radius: 8px; background: #F1F5F9; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; overflow-x: auto; }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">JS Sandbox Runner</div>
    <div style="font-size:13px;color:#475569;">脚本已在隔离沙箱中执行，可在下方 Console 查看输出，或切换右上角模板体验完整 HTML/Canvas 演示。</div>
    <div id="root"></div>
  </div>
<script>
try {
${cleanedJs}
  if (typeof hello === "function") {
    var r = hello("3pace");
    console.log("hello('3pace') =>", r);
    document.getElementById("root").innerHTML = "<pre>" + String(r) + "</pre>";
  }
} catch (err) {
  console.error(err);
  document.getElementById("root").innerHTML = "<pre style='color:#DC2626;'>" + String(err) + "</pre>";
}
</script>
</body>
</html>`;
}

export function CodeInteractiveEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const [code, setCode] = useState(doc.content || "");
  const [renderedCode, setRenderedCode] = useState(doc.content || "");
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [viewport, setViewport] = useState<ViewportPreset>("desktop");
  const [hotReload, setHotReload] = useState(true);
  const [resetNonce, setResetNonce] = useState(0);
  const [consoleLogs, setConsoleLogs] = useState<ConsoleEntry[]>([]);
  const [consoleOpen, setConsoleOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving">("saved");
  const [pendingTemplate, setPendingTemplate] = useState<DemoTemplate | null>(null);
  const [historyState, setHistoryState] = useState<{ past: string[]; future: string[] }>({
    past: [],
    future: [],
  });

  const channelId = useMemo(() => `demo-${doc.id}`, [doc.id]);
  const docIdRef = useRef(doc.id);
  const codeRef = useRef(code);
  codeRef.current = code;
  const lastCommittedRef = useRef(doc.content);
  const saveTimerRef = useRef<number | null>(null);
  const reloadTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDocsSelectionLabel(
      viewMode === "preview" ? "实时预览" : viewMode === "split" ? "分屏交互沙箱" : "源码编辑",
    );
  }, [viewMode, setDocsSelectionLabel]);

  // Sync doc switch or external update
  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (!readOnly) {
          void updateDocOptimistic(docIdRef.current, { content: codeRef.current });
        }
      }
      docIdRef.current = doc.id;
      lastCommittedRef.current = doc.content;
      setCode(doc.content || "");
      setRenderedCode(doc.content || "");
      setConsoleLogs([]);
      setResetNonce((n) => n + 1);
      setHistoryState({ past: [], future: [] });
      setPendingTemplate(null);
      setSaveStatus("saved");
      return;
    }
    if (doc.content !== lastCommittedRef.current && saveTimerRef.current === null) {
      lastCommittedRef.current = doc.content;
      setCode(doc.content || "");
      setRenderedCode(doc.content || "");
    }
  }, [doc.id, doc.content, readOnly, updateDocOptimistic]);

  // Flush save on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (!readOnly) {
          void updateDocOptimistic(docIdRef.current, { content: codeRef.current });
        }
      }
      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
    };
  }, [readOnly, updateDocOptimistic]);

  // Listen for iframe console postMessage events
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as
        | { __tpDemoConsole?: boolean; channelId?: string; level?: ConsoleEntry["level"]; text?: string }
        | undefined;
      if (!data || !data.__tpDemoConsole || data.channelId !== channelId) return;
      const now = new Date();
      const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
      setConsoleLogs((prev) => [
        ...prev.slice(-79),
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          level: data.level ?? "log",
          text: String(data.text ?? ""),
          time,
        },
      ]);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [channelId]);

  const commitCode = useCallback(
    (nextCode: string, immediateReload = false, recordHistory = true) => {
      if (recordHistory && nextCode !== codeRef.current) {
        const prevSnapshot = codeRef.current;
        setHistoryState((h) => ({
          past: [...h.past.slice(-49), prevSnapshot],
          future: [],
        }));
      }
      setCode(nextCode);
      codeRef.current = nextCode;
      if (!readOnly) {
        lastCommittedRef.current = nextCode;
        setSaveStatus("saving");
        if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
        const targetId = doc.id;
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void updateDocOptimistic(targetId, { content: nextCode });
          setSaveStatus("saved");
        }, 260);
      }

      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
      if (immediateReload) {
        setConsoleLogs([]);
        setRenderedCode(nextCode);
      } else if (hotReload) {
        reloadTimerRef.current = window.setTimeout(() => {
          reloadTimerRef.current = null;
          setConsoleLogs([]);
          setRenderedCode(nextCode);
        }, 240);
      }
    },
    [doc.id, hotReload, readOnly, updateDocOptimistic],
  );

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.past.length === 0) return h;
      const prev = h.past[h.past.length - 1]!;
      const cur = codeRef.current;
      commitCode(prev, false, false);
      return { past: h.past.slice(0, -1), future: [cur, ...h.future.slice(0, 49)] };
    });
  }, [readOnly, commitCode]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0]!;
      const cur = codeRef.current;
      commitCode(next, false, false);
      return { past: [...h.past.slice(-49), cur], future: h.future.slice(1) };
    });
  }, [readOnly, commitCode]);

  const handleManualRun = () => {
    setConsoleLogs([]);
    setRenderedCode(code);
    setResetNonce((n) => n + 1);
  };

  const handleApplyTemplate = (tpl: DemoTemplate) => {
    if (readOnly) return;
    if (codeRef.current.trim() && codeRef.current.trim() !== tpl.code.trim()) {
      setPendingTemplate(tpl);
      return;
    }
    commitCode(tpl.code, true);
  };

  const handleCodeKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab" && !readOnly) {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const val = el.value;

      if (start === end && !e.shiftKey) {
        let usedExec = false;
        try {
          usedExec = document.execCommand("insertText", false, "  ");
        } catch {
          usedExec = false;
        }
        if (usedExec) {
          commitCode(el.value);
          return;
        }
        const next = `${val.slice(0, start)}  ${val.slice(end)}`;
        commitCode(next);
        window.requestAnimationFrame(() => el.setSelectionRange(start + 2, start + 2));
        return;
      }

      const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const lineEndRaw = val.indexOf("\n", end);
      const lineEnd = lineEndRaw === -1 ? val.length : lineEndRaw;
      const selectedLines = val.slice(lineStart, lineEnd).split("\n");
      let firstDelta = 0;
      const transformed = selectedLines.map((l, idx) => {
        const nl = e.shiftKey ? l.replace(/^ {1,2}/, "") : `  ${l}`;
        if (idx === 0) firstDelta = nl.length - l.length;
        return nl;
      });
      const rep = transformed.join("\n");
      const nextStart = Math.max(lineStart, start + firstDelta);
      const nextEnd = lineStart + rep.length;

      let usedExec = false;
      try {
        el.setSelectionRange(lineStart, lineEnd);
        usedExec = document.execCommand("insertText", false, rep);
      } catch {
        usedExec = false;
      }
      if (usedExec) {
        commitCode(el.value);
        el.setSelectionRange(nextStart, nextEnd);
        return;
      }

      const next = `${val.slice(0, lineStart)}${rep}${val.slice(lineEnd)}`;
      commitCode(next);
      window.requestAnimationFrame(() => el.setSelectionRange(nextStart, nextEnd));
    }
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const srcDoc = useMemo(() => buildSandboxSrcDoc(renderedCode, channelId), [renderedCode, channelId]);
  const errorCount = consoleLogs.filter((l) => l.level === "error").length;

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Top Toolbar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        {/* Mode Segmented Switcher */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex items-center rounded-[9px] p-0.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                { id: "preview", label: "实时预览", icon: Eye },
                { id: "split", label: "分屏双栏", icon: Columns2 },
                { id: "code", label: "纯代码", icon: Code2 },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = viewMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setViewMode(id)}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] transition-all cursor-pointer border-0",
                  )}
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

          {viewMode !== "code" ? (
            <div
              className="inline-flex items-center rounded-[9px] p-0.5"
              style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <button
                type="button"
                title="桌面视口 (100%)"
                onClick={() => setViewport("desktop")}
                className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] cursor-pointer border-0"
                style={{
                  background: viewport === "desktop" ? "var(--bg-elevated)" : "transparent",
                  color: viewport === "desktop" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  fontWeight: viewport === "desktop" ? 600 : 450,
                }}
              >
                <Monitor size={12.5} />
                <span>Desktop</span>
              </button>
              <button
                type="button"
                title="移动端视口 (390px)"
                onClick={() => setViewport("mobile")}
                className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] cursor-pointer border-0"
                style={{
                  background: viewport === "mobile" ? "var(--bg-elevated)" : "transparent",
                  color: viewport === "mobile" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  fontWeight: viewport === "mobile" ? 600 : 450,
                }}
              >
                <Smartphone size={12.5} />
                <span>390px</span>
              </button>
            </div>
          ) : null}

          {!readOnly ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="撤销"
                disabled={historyState.past.length === 0}
                onClick={handleUndo}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-subtle)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <Undo2 size={13} />
              </button>
              <button
                type="button"
                title="重做"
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

        {/* Starter Templates + Run Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {!readOnly ? (
            <div className="flex items-center gap-1">
              <span className="inline-flex items-center gap-1 text-[11px] mr-0.5" style={{ color: "var(--ink-muted)" }}>
                <Sparkles size={11.5} /> 模板:
              </span>
              {CODE_DEMO_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  title={tpl.subtitle}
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
            onClick={() => setHotReload((v) => !v)}
            className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] cursor-pointer border-0"
            style={{
              background: hotReload ? "var(--bg-subtle)" : "transparent",
              color: hotReload ? "var(--ink-primary)" : "var(--ink-muted)",
            }}
            title="切换代码热更新"
          >
            <span
              className="inline-block h-1.5 w-1.5 rounded-full"
              style={{ background: hotReload ? "#10B981" : "var(--ink-muted)" }}
            />
            <span>热重载</span>
          </button>

          <button
            type="button"
            onClick={handleManualRun}
            className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium cursor-pointer border-0"
            style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}
          >
            <Play size={11.5} />
            <span>运行</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopyCode()}
            className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11.5px] cursor-pointer"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
              color: "var(--ink-secondary)",
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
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
            载入模板「<strong>{pendingTemplate.label}</strong>」将替换当前代码（可随时撤销），确认继续吗？
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                commitCode(pendingTemplate.code, true);
                setPendingTemplate(null);
              }}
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

      {/* Main Split Workspace */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {viewMode !== "preview" ? (
          <div
            className={cn("flex min-h-0 flex-col", viewMode === "split" ? "w-1/2" : "w-full")}
            style={{
              borderRight: viewMode === "split" ? "0.5px solid var(--edge-hairline)" : undefined,
              background: "var(--bg-canvas)",
            }}
          >
            <div
              className="flex h-7 shrink-0 items-center justify-between px-3 text-[11px]"
              style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)", color: "var(--ink-muted)" }}
            >
              <span>HTML / CSS / JS / SVG / Canvas</span>
              <span className="tp-tabular">{code.split("\n").length} 行</span>
            </div>
            <textarea
              value={code}
              readOnly={readOnly}
              spellCheck={false}
              onKeyDown={handleCodeKeyDown}
              onChange={(e) => commitCode(e.target.value)}
              placeholder="在此编写 HTML / CSS / JS / Canvas / SVG 交互演示代码，或点击顶部模板一键生成…"
              className="font-mono-code flex-1 w-full resize-none border-0 bg-transparent p-4 outline-none"
              style={{
                fontSize: 12.5,
                lineHeight: 1.65,
                color: "var(--ink-primary)",
                tabSize: 2,
              }}
            />
          </div>
        ) : null}

        {viewMode !== "code" ? (
          <div
            className={cn("flex min-h-0 flex-col overflow-hidden", viewMode === "split" ? "w-1/2" : "w-full")}
            style={{ background: "var(--bg-subtle)" }}
          >
            {/* Preview Canvas Container */}
            <div className="flex flex-1 min-h-0 items-stretch justify-center overflow-auto p-3">
              <div
                className="flex flex-col overflow-hidden transition-all"
                style={{
                  width: viewport === "mobile" ? 390 : "100%",
                  maxWidth: "100%",
                  height: "100%",
                  borderRadius: viewport === "mobile" ? 20 : 10,
                  border: "0.5px solid var(--edge-strong)",
                  background: "#FFFFFF",
                  boxShadow: viewport === "mobile" ? "var(--shadow-popover)" : "none",
                }}
              >
                {viewport === "mobile" ? (
                  <div
                    className="flex h-7 shrink-0 items-center justify-between px-4 text-[10.5px] font-medium"
                    style={{ background: "#F8FAFC", borderBottom: "0.5px solid #E2E8F0", color: "#64748B" }}
                  >
                    <span>Mobile Preview</span>
                    <span className="tp-tabular">390px</span>
                  </div>
                ) : null}
                <iframe
                  key={resetNonce}
                  title={`demo-preview-${doc.id}`}
                  sandbox="allow-scripts"
                  srcDoc={srcDoc}
                  className="h-full w-full flex-1 border-0 bg-white"
                />
              </div>
            </div>

            {/* Captured Console Strip */}
            <div
              className="shrink-0 flex flex-col"
              style={{ background: "var(--bg-panel)", borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex h-8 items-center justify-between px-3">
                <button
                  type="button"
                  onClick={() => setConsoleOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 border-0 bg-transparent text-[11.5px] font-medium cursor-pointer"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <Terminal size={12.5} />
                  <span>Console</span>
                  <span
                    className="tp-tabular rounded-full px-1.5 py-0.2 text-[10px]"
                    style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
                  >
                    {consoleLogs.length}
                  </span>
                  {errorCount > 0 ? (
                    <span
                      className="tp-tabular rounded-full px-1.5 py-0.2 text-[10px] font-semibold"
                      style={{ background: "rgba(239,68,68,0.14)", color: "#EF4444" }}
                    >
                      {errorCount} error
                    </span>
                  ) : null}
                </button>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="重新加载预览"
                    onClick={handleManualRun}
                    className="inline-flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-[11px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-subtle)]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <RotateCcw size={11} />
                  </button>
                  <button
                    type="button"
                    title="清空 Console"
                    onClick={() => setConsoleLogs([])}
                    className="inline-flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-[11px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-subtle)]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>

              {consoleOpen ? (
                <div
                  className="font-mono-code max-h-[128px] overflow-y-auto px-3 pb-2 text-[11.5px]"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  {consoleLogs.length === 0 ? (
                    <div className="py-2 text-[11px]" style={{ color: "var(--ink-muted)" }}>
                      暂无 console 输出 — 沙箱中的 console.log / warn / error 将自动显示在此处
                    </div>
                  ) : (
                    consoleLogs.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex items-start gap-2 py-1"
                        style={{
                          borderBottom: "0.5px solid var(--edge-hairline)",
                          color:
                            entry.level === "error"
                              ? "#EF4444"
                              : entry.level === "warn"
                                ? "#D97706"
                                : "var(--ink-secondary)",
                        }}
                      >
                        <span className="tp-tabular shrink-0 text-[10px]" style={{ color: "var(--ink-muted)" }}>
                          {entry.time}
                        </span>
                        <span className="shrink-0 uppercase text-[10px] font-semibold opacity-75">{entry.level}</span>
                        <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{entry.text}</span>
                      </div>
                    ))
                  )}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
