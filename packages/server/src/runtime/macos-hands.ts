import { execFileSync } from "node:child_process";

export interface MacosUiNode {
  id: string;
  role: string;
  name: string;
  title?: string;
  value?: string;
  description?: string;
  enabled?: boolean;
  focused?: boolean;
  depth: number;
  path: string;
}

export interface MacosUiTreeDiffChange {
  id: string;
  role: string;
  name: string;
  field: "name" | "title" | "value" | "enabled" | "focused";
  before?: string;
  after?: string;
}

export interface MacosUiTreeDiff {
  added: MacosUiNode[];
  removed: Array<{ id: string; role: string; name: string; path: string }>;
  changed: MacosUiTreeDiffChange[];
  unchangedCount: number;
  summary: string;
}

export interface MacosUiTreeResult {
  ok: boolean;
  appName: string;
  windowTitle: string;
  platform: string;
  snapshotId: string;
  totalNodes: number;
  nodes: MacosUiNode[];
  diff: MacosUiTreeDiff | null;
  isIncremental: boolean;
  simulated?: boolean;
  note?: string;
  error?: string;
}

export type MacosUiActionType = "click" | "type" | "press_key" | "menu_item";

export interface MacosUiActionResult {
  ok: boolean;
  action: MacosUiActionType;
  appName: string;
  target: string;
  executed: boolean;
  output?: string;
  simulated?: boolean;
  error?: string;
}

export interface MacosJxaRunResult {
  ok: boolean;
  language: "JavaScript" | "AppleScript";
  executed: boolean;
  output: string;
  simulated?: boolean;
  error?: string;
}

interface StoredUiSnapshot {
  snapshotId: string;
  appName: string;
  windowTitle: string;
  nodes: MacosUiNode[];
  capturedAt: number;
}

const MAX_CACHED_APP_SNAPSHOTS = 24;
/**
 * Snapshot cache keyed by (botId, threadId, app). Diffs contain removed node names and previous field
 * values, so a snapshot must only ever be diffed against by the same authorized caller in the same
 * conversation — never handed to another bot/thread reading the same app.
 */
const uiSnapshotCache = new Map<string, StoredUiSnapshot>();

/** Identity of the authorized caller a UI-tree snapshot belongs to. */
export interface MacosUiSnapshotScope {
  botId?: string | null;
  threadId?: string | null;
}

function uiSnapshotCacheKey(scope: MacosUiSnapshotScope | undefined, appName: string): string {
  const botPart = scope?.botId ? String(scope.botId) : "_anon";
  const threadPart = scope?.threadId ? String(scope.threadId) : "_nothread";
  return JSON.stringify([botPart, threadPart, appName.toLowerCase()]);
}

/** True when JXA/osascript should be simulated (test mode without an explicit executeReal opt-in). */
function isMacosHandsSimulated(args: Record<string, unknown>): boolean {
  return process.env.THREE_PACE_TEST_MODE === "1" && args.executeReal !== true;
}

export function clearMacosUiSnapshots(): void {
  uiSnapshotCache.clear();
}

function cacheUiSnapshot(key: string, snap: StoredUiSnapshot): void {
  if (uiSnapshotCache.has(key)) {
    uiSnapshotCache.delete(key);
  }
  uiSnapshotCache.set(key, snap);
  while (uiSnapshotCache.size > MAX_CACHED_APP_SNAPSHOTS) {
    const oldest = uiSnapshotCache.keys().next().value;
    if (oldest !== undefined) uiSnapshotCache.delete(oldest);
    else break;
  }
}

function sanitizeLine(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\r\n\0]/g, " ")
    .trim();
}

export function computeUiTreeDiff(
  prevNodes: MacosUiNode[],
  nextNodes: MacosUiNode[],
): MacosUiTreeDiff {
  const prevByKey = new Map<string, MacosUiNode>();
  for (const n of prevNodes) {
    prevByKey.set(n.path || n.id, n);
  }
  const nextByKey = new Map<string, MacosUiNode>();
  for (const n of nextNodes) {
    nextByKey.set(n.path || n.id, n);
  }

  const added: MacosUiNode[] = [];
  const removed: Array<{ id: string; role: string; name: string; path: string }> = [];
  const changed: MacosUiTreeDiffChange[] = [];
  let unchangedCount = 0;

  for (const [key, next] of nextByKey.entries()) {
    const prev = prevByKey.get(key);
    if (!prev) {
      added.push(next);
      continue;
    }
    let nodeChanged = false;
    const fields: Array<"name" | "title" | "value" | "enabled" | "focused"> = [
      "name",
      "title",
      "value",
      "enabled",
      "focused",
    ];
    for (const field of fields) {
      const beforeVal = prev[field] !== undefined ? String(prev[field]) : undefined;
      const afterVal = next[field] !== undefined ? String(next[field]) : undefined;
      if (beforeVal !== afterVal) {
        nodeChanged = true;
        changed.push({
          id: next.id,
          role: next.role,
          name: next.name,
          field,
          before: beforeVal,
          after: afterVal,
        });
      }
    }
    if (!nodeChanged) unchangedCount += 1;
  }

  for (const [key, prev] of prevByKey.entries()) {
    if (!nextByKey.has(key)) {
      removed.push({ id: prev.id, role: prev.role, name: prev.name, path: prev.path });
    }
  }

  const summary =
    added.length === 0 && removed.length === 0 && changed.length === 0
      ? `无变化（${unchangedCount} 个节点保持不变）`
      : `新增 ${added.length} · 移除 ${removed.length} · 变更 ${changed.length} · 未变 ${unchangedCount}`;

  return { added, removed, changed, unchangedCount, summary };
}

function buildJxaUiTreeScript(appName: string | null, maxDepth: number, maxNodes: number): string {
  const appLiteral = JSON.stringify(appName ?? "");
  return `
const se = Application("System Events");
const targetAppName = ${appLiteral};
let proc = null;
if (targetAppName) {
  const matches = se.applicationProcesses.whose({ name: targetAppName })();
  if (matches && matches.length > 0) proc = matches[0];
} else {
  const fronts = se.applicationProcesses.whose({ frontmost: true })();
  if (fronts && fronts.length > 0) proc = fronts[0];
}
if (!proc) {
  JSON.stringify({ ok: false, error: targetAppName ? ("未找到运行中的应用: " + targetAppName) : "未找到前台应用" });
} else {
  const resolvedApp = String(proc.name() || targetAppName || "Unknown");
  let winTitle = "";
  let rootWin = null;
  try {
    const wins = proc.windows();
    if (wins && wins.length > 0) {
      rootWin = wins[0];
      winTitle = String(rootWin.name() || "");
    }
  } catch (e) {}

  const nodes = [];
  const MAX_DEPTH = ${maxDepth};
  const MAX_NODES = ${maxNodes};

  function safeCall(fn, fallback) {
    try {
      const v = fn();
      return v === undefined || v === null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function walk(el, depth, pathPrefix) {
    if (nodes.length >= MAX_NODES || depth > MAX_DEPTH) return;
    const role = String(safeCall(() => el.role(), "AXUnknown"));
    const title = String(safeCall(() => el.title(), "") || "");
    const desc = String(safeCall(() => el.description(), "") || "");
    const rawName = String(safeCall(() => el.name(), "") || title || desc || "");
    const valRaw = safeCall(() => el.value(), "");
    const value = typeof valRaw === "string" || typeof valRaw === "number" || typeof valRaw === "boolean"
      ? String(valRaw).slice(0, 120)
      : "";
    const enabled = safeCall(() => el.enabled(), true);
    const focused = safeCall(() => el.focused(), false);
    const nodeId = "ax_" + nodes.length;
    const seg = role + (rawName ? ("[" + rawName.slice(0, 40) + "]") : ("#" + nodes.length));
    const nodePath = pathPrefix ? (pathPrefix + "/" + seg) : seg;

    const entry = {
      id: nodeId,
      role,
      name: rawName.slice(0, 80),
      depth,
      path: nodePath,
    };
    if (title && title !== rawName) entry.title = title.slice(0, 80);
    if (value) entry.value = value;
    if (desc && desc !== rawName) entry.description = desc.slice(0, 80);
    if (typeof enabled === "boolean") entry.enabled = enabled;
    if (focused === true) entry.focused = true;
    nodes.push(entry);

    if (depth < MAX_DEPTH && nodes.length < MAX_NODES) {
      const children = safeCall(() => el.uiElements(), []);
      if (children && children.length) {
        for (let i = 0; i < children.length && nodes.length < MAX_NODES; i += 1) {
          walk(children[i], depth + 1, nodePath);
        }
      }
    }
  }

  if (rootWin) {
    walk(rootWin, 0, resolvedApp);
  }
  JSON.stringify({ ok: true, appName: resolvedApp, windowTitle: winTitle, nodes });
}
`.trim();
}

export function execMacosUiTree(
  args: Record<string, unknown> = {},
  scope?: MacosUiSnapshotScope,
): MacosUiTreeResult {
  const requestedApp = sanitizeLine(args.appName ?? args.app ?? "");
  const maxDepthRaw = Number(args.maxDepth);
  const maxDepth = Number.isFinite(maxDepthRaw) ? Math.max(1, Math.min(8, Math.round(maxDepthRaw))) : 4;
  const maxNodesRaw = Number(args.maxNodes);
  const maxNodes = Number.isFinite(maxNodesRaw) ? Math.max(10, Math.min(300, Math.round(maxNodesRaw))) : 120;
  const diffOnly = args.diffOnly === true;
  const resetSnapshot = args.resetSnapshot === true;
  const snapshotId = `axsnap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const finalize = (
    appName: string,
    windowTitle: string,
    nodes: MacosUiNode[],
    extra?: { simulated?: boolean; note?: string },
  ): MacosUiTreeResult => {
    const cacheKey = uiSnapshotCacheKey(scope, appName);
    const prev = resetSnapshot ? undefined : uiSnapshotCache.get(cacheKey);
    const diff = prev ? computeUiTreeDiff(prev.nodes, nodes) : null;
    cacheUiSnapshot(cacheKey, {
      snapshotId,
      appName,
      windowTitle,
      nodes,
      capturedAt: Date.now(),
    });
    const isIncremental = Boolean(diff && diffOnly);
    return {
      ok: true,
      appName,
      windowTitle,
      platform: process.platform,
      snapshotId,
      totalNodes: nodes.length,
      nodes: isIncremental ? [] : nodes,
      diff,
      isIncremental,
      ...(extra?.simulated ? { simulated: true } : {}),
      ...(extra?.note ? { note: extra.note } : {}),
    };
  };

  if (isMacosHandsSimulated(args)) {
    const simApp = requestedApp || "Finder";
    const simTitle =
      typeof args._simulatedWindowTitle === "string" ? args._simulatedWindowTitle : `${simApp} Window`;
    const simNodes: MacosUiNode[] = Array.isArray(args._simulatedNodes)
      ? (args._simulatedNodes as MacosUiNode[])
      : [
          {
            id: "ax_0",
            role: "AXWindow",
            name: simTitle,
            enabled: true,
            depth: 0,
            path: `${simApp}/AXWindow[${simTitle}]`,
          },
          {
            id: "ax_1",
            role: "AXButton",
            name: "Confirm",
            enabled: true,
            depth: 1,
            path: `${simApp}/AXWindow[${simTitle}]/AXButton[Confirm]`,
          },
          {
            id: "ax_2",
            role: "AXTextField",
            name: "Search",
            value: "",
            enabled: true,
            depth: 1,
            path: `${simApp}/AXWindow[${simTitle}]/AXTextField[Search]`,
          },
        ];
    return finalize(simApp, simTitle, simNodes, { simulated: true });
  }

  if (process.platform !== "darwin") {
    return {
      ok: false,
      appName: requestedApp || "UnsupportedOS",
      windowTitle: "",
      platform: process.platform,
      snapshotId,
      totalNodes: 0,
      nodes: [],
      diff: null,
      isIncremental: false,
      error: "macos_ui_tree 仅支持 macOS",
    };
  }

  const script = buildJxaUiTreeScript(requestedApp || null, maxDepth, maxNodes);
  try {
    const raw = execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
      encoding: "utf8",
      timeout: 8_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const parsed = JSON.parse(raw) as {
      ok?: boolean;
      appName?: string;
      windowTitle?: string;
      nodes?: MacosUiNode[];
      error?: string;
    };
    if (!parsed.ok) {
      return {
        ok: false,
        appName: requestedApp || "Unknown",
        windowTitle: "",
        platform: process.platform,
        snapshotId,
        totalNodes: 0,
        nodes: [],
        diff: null,
        isIncremental: false,
        error: parsed.error || "无法读取 macOS 无障碍 UI 树",
      };
    }
    return finalize(
      parsed.appName || requestedApp || "Unknown",
      parsed.windowTitle || "",
      Array.isArray(parsed.nodes) ? parsed.nodes : [],
    );
  } catch (err) {
    return {
      ok: false,
      appName: requestedApp || "Unknown",
      windowTitle: "",
      platform: process.platform,
      snapshotId,
      totalNodes: 0,
      nodes: [],
      diff: null,
      isIncremental: false,
      error:
        err instanceof Error
          ? err.message.slice(0, 240)
          : "无法读取 macOS 无障碍树（请在系统设置 → 隐私与安全性 → 辅助功能中授权）",
    };
  }
}

const VALID_UI_ACTIONS = new Set<MacosUiActionType>(["click", "type", "press_key", "menu_item"]);

/**
 * Builds the JXA program for a semantic UI action. The program is a single `run()` function whose JSON
 * result is the script's final expression (what osascript prints).
 *
 * Safety invariants for keyboard actions (`type`, `press_key`):
 *  - When an app is named, it MUST be verified frontmost after activation; activation failures are fatal.
 *  - When `type` names a target field (role/name), the field MUST exist and be verified focused before any
 *    keystroke is sent. A missing field never falls through to a global keystroke.
 *  - Immediately before any keystroke the selected process (named, or inferred as frontmost when appName is
 *    omitted) MUST still be frontmost; otherwise the action is refused.
 */
export function buildMacosUiActionJxaScript(params: {
  action: MacosUiActionType;
  appName: string;
  role: string;
  name: string;
  text: string;
  key: string;
  modifiers: string[];
  menuPath: string[];
}): string {
  const cfg = JSON.stringify(params);
  return `
const cfg = ${cfg};
function safe(fn, fb) {
  try { const v = fn(); return v === undefined || v === null ? fb : v; } catch (e) { return fb; }
}
function pause(sec) {
  try { delay(sec); } catch (e) {}
}
function run() {
  const se = Application("System Events");
  const isKeyboardAction = cfg.action === "type" || cfg.action === "press_key";
  let activationError = "";
  let proc = null;
  if (cfg.appName) {
    try { Application(cfg.appName).activate(); } catch (e) { activationError = String((e && e.message) || e); }
    const matches = safe(() => se.applicationProcesses.whose({ name: cfg.appName })(), []);
    if (matches && matches.length > 0) proc = matches[0];
  } else {
    const fronts = safe(() => se.applicationProcesses.whose({ frontmost: true })(), []);
    if (fronts && fronts.length > 0) proc = fronts[0];
  }
  if (!proc) {
    return { ok: false, error: "未找到目标应用进程: " + (cfg.appName || "frontmost") };
  }
  const appName = String(safe(() => proc.name(), "") || cfg.appName || "Unknown");

  function isFrontmost() {
    return safe(() => proc.frontmost(), false) === true;
  }
  function waitFrontmost() {
    for (let i = 0; i < 20; i += 1) {
      if (isFrontmost()) return true;
      pause(0.05);
    }
    return isFrontmost();
  }
  function isFocused(el) {
    return safe(() => el.focused(), false) === true;
  }
  function findElement(el, role, name, depth) {
    if (depth > 6) return null;
    const r = String(safe(() => el.role(), ""));
    const n = String(safe(() => el.name(), "") || safe(() => el.title(), "") || safe(() => el.description(), "") || "");
    const roleMatch = !role || r.toLowerCase() === role.toLowerCase();
    const nameMatch = !name || n.toLowerCase().includes(name.toLowerCase());
    if (roleMatch && nameMatch && (role || name)) return el;
    const children = safe(() => el.uiElements(), []);
    if (children && children.length) {
      for (let i = 0; i < children.length; i += 1) {
        const hit = findElement(children[i], role, name, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  }
  function findInFirstWindow(role, name) {
    const wins = safe(() => proc.windows(), []);
    if (!wins || wins.length === 0) return null;
    return findElement(wins[0], role, name, 0);
  }

  // Keyboard input goes to whatever app is frontmost, so the named app must verifiably be in front.
  if (isKeyboardAction && cfg.appName && !waitFrontmost()) {
    return {
      ok: false,
      appName,
      error: "无法将目标应用切换到前台，已拒绝发送键盘输入: " + cfg.appName + (activationError ? " (" + activationError + ")" : ""),
    };
  }

  if (cfg.action === "click") {
    const target = findInFirstWindow(cfg.role, cfg.name);
    if (!target) {
      return { ok: false, appName, error: "未找到匹配的语义元素: " + (cfg.role || "*") + " / " + (cfg.name || "*") };
    }
    target.click();
    return { ok: true, appName, output: "clicked " + (cfg.role || "element") + " " + (cfg.name || "") };
  }

  if (cfg.action === "type") {
    if (cfg.role || cfg.name) {
      const target = findInFirstWindow(cfg.role, cfg.name);
      if (!target) {
        return { ok: false, appName, error: "未找到目标输入元素，已拒绝输入: " + (cfg.role || "*") + " / " + (cfg.name || "*") };
      }
      try { target.focused = true; } catch (e) {}
      if (!isFocused(target)) {
        try { target.click(); } catch (e) {}
        pause(0.05);
      }
      if (!isFocused(target)) {
        return { ok: false, appName, error: "无法确认目标输入元素已获得焦点，已拒绝输入: " + (cfg.role || "*") + " / " + (cfg.name || "*") };
      }
    }
    // Focusing/clicking or the AX lookup may have let another app take focus. Re-verify the selected
    // process (named OR inferred-frontmost) is still in front immediately before the global keystroke.
    if (!isFrontmost()) {
      return { ok: false, appName, error: "目标应用已不在前台，已拒绝输入: " + appName };
    }
    se.keystroke(cfg.text);
    return { ok: true, appName, output: "typed " + cfg.text.length + " chars" };
  }

  if (cfg.action === "press_key") {
    const modMap = {
      cmd: "command down",
      command: "command down",
      ctrl: "control down",
      control: "control down",
      alt: "option down",
      option: "option down",
      shift: "shift down",
    };
    const using = (cfg.modifiers || []).map((m) => modMap[String(m).toLowerCase()]).filter(Boolean);
    const opts = using.length > 0 ? { using } : {};
    // Same invariant as "type": the selected process must still be frontmost right before the key event.
    if (!isFrontmost()) {
      return { ok: false, appName, error: "目标应用已不在前台，已拒绝按键: " + appName };
    }
    if (cfg.key.length === 1) {
      se.keystroke(cfg.key, opts);
    } else {
      const keyCodes = { enter: 36, return: 36, tab: 48, space: 49, escape: 53, esc: 53, delete: 51, backspace: 51, up: 126, down: 125, left: 123, right: 124 };
      const code = keyCodes[cfg.key.toLowerCase()];
      if (code !== undefined) se.keyCode(code, opts);
      else se.keystroke(cfg.key, opts);
    }
    return { ok: true, appName, output: "pressed " + (using.length ? using.join("+") + "+" : "") + cfg.key };
  }

  if (cfg.action === "menu_item") {
    const mp = cfg.menuPath || [];
    const menuBar = proc.menuBars[0];
    let item = menuBar.menuBarItems.byName(mp[0]).menus[0];
    for (let i = 1; i < mp.length - 1; i += 1) {
      item = item.menuItems.byName(mp[i]).menus[0];
    }
    item.menuItems.byName(mp[mp.length - 1]).click();
    return { ok: true, appName, output: "clicked menu " + mp.join(" > ") };
  }

  return { ok: false, appName, error: "Unsupported action: " + cfg.action };
}
JSON.stringify(run());
`.trim();
}

export function execMacosUiAction(args: Record<string, unknown>): MacosUiActionResult {
  const actionRaw = sanitizeLine(args.action).toLowerCase() as MacosUiActionType;
  const appName = sanitizeLine(args.appName ?? args.app ?? "");
  const role = sanitizeLine(args.role ?? "");
  const name = sanitizeLine(args.name ?? args.target ?? "");
  const text = typeof args.text === "string" ? args.text : "";
  const key = sanitizeLine(args.key ?? "");
  const modifiers = Array.isArray(args.modifiers)
    ? args.modifiers.map((m) => sanitizeLine(m)).filter(Boolean)
    : [];
  const menuPath = Array.isArray(args.menuPath)
    ? args.menuPath.map((m) => sanitizeLine(m)).filter(Boolean)
    : typeof args.menuPath === "string" && args.menuPath.trim()
      ? args.menuPath.split(">").map((s) => s.trim()).filter(Boolean)
      : [];

  if (!VALID_UI_ACTIONS.has(actionRaw)) {
    return {
      ok: false,
      action: actionRaw || "click",
      appName: appName || "frontmost",
      target: name || role || "",
      executed: false,
      error: "action 必须是 click / type / press_key / menu_item 之一",
    };
  }
  if (actionRaw === "click" && !name && !role) {
    return {
      ok: false,
      action: actionRaw,
      appName: appName || "frontmost",
      target: "",
      executed: false,
      error: "click 操作需要提供语义定位 name 或 role",
    };
  }
  if (actionRaw === "type" && !text) {
    return {
      ok: false,
      action: actionRaw,
      appName: appName || "frontmost",
      target: name || role || "focused",
      executed: false,
      error: "type 操作需要提供非空 text",
    };
  }
  if (actionRaw === "press_key" && !key) {
    return {
      ok: false,
      action: actionRaw,
      appName: appName || "frontmost",
      target: "",
      executed: false,
      error: "press_key 操作需要提供 key",
    };
  }
  if (actionRaw === "menu_item" && menuPath.length < 2) {
    return {
      ok: false,
      action: actionRaw,
      appName: appName || "frontmost",
      target: menuPath.join(" > "),
      executed: false,
      error: "menu_item 操作需要提供至少两级 menuPath（如 ['File', 'New Window']）",
    };
  }

  const targetDesc =
    actionRaw === "menu_item"
      ? menuPath.join(" > ")
      : actionRaw === "press_key"
        ? [...modifiers, key].join("+")
        : [role, name].filter(Boolean).join(":") || "focused";

  if (isMacosHandsSimulated(args)) {
    // Simulation never claims the action was executed.
    return {
      ok: true,
      action: actionRaw,
      appName: appName || "Finder",
      target: targetDesc,
      executed: false,
      output: `[test-mode] macos_ui_action(${actionRaw}) -> ${targetDesc}`,
      simulated: true,
    };
  }

  if (process.platform !== "darwin") {
    return {
      ok: false,
      action: actionRaw,
      appName: appName || "frontmost",
      target: targetDesc,
      executed: false,
      error: `macos_ui_action 仅支持 macOS（当前平台：${process.platform}）`,
    };
  }

  const script = buildMacosUiActionJxaScript({
    action: actionRaw,
    appName,
    role,
    name,
    text,
    key,
    modifiers,
    menuPath,
  });
  try {
    const raw = execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const parsed = JSON.parse(raw) as { ok?: boolean; appName?: string; output?: string; error?: string };
    if (!parsed.ok) {
      return {
        ok: false,
        action: actionRaw,
        appName: parsed.appName || appName || "frontmost",
        target: targetDesc,
        executed: false,
        error: parsed.error || "macos_ui_action 执行失败",
      };
    }
    return {
      ok: true,
      action: actionRaw,
      appName: parsed.appName || appName || "frontmost",
      target: targetDesc,
      executed: true,
      output: parsed.output || "ok",
    };
  } catch (err) {
    return {
      ok: false,
      action: actionRaw,
      appName: appName || "frontmost",
      target: targetDesc,
      executed: false,
      error: err instanceof Error ? err.message.slice(0, 240) : "macos_ui_action 执行异常",
    };
  }
}

export function execMacosJxaRun(args: Record<string, unknown>): MacosJxaRunResult {
  const script = typeof args.script === "string" ? args.script.trim() : "";
  const langRaw = sanitizeLine(args.language ?? "JavaScript").toLowerCase();
  const language: "JavaScript" | "AppleScript" =
    langRaw === "applescript" || langRaw === "as" ? "AppleScript" : "JavaScript";

  if (!script) {
    return {
      ok: false,
      language,
      executed: false,
      output: "",
      error: "缺少脚本内容 (script)",
    };
  }

  const timeoutRaw = Number(args.timeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw) ? Math.max(1_000, Math.min(30_000, Math.round(timeoutRaw))) : 10_000;

  if (isMacosHandsSimulated(args)) {
    // Simulation validates input only; it never claims the script was executed.
    return {
      ok: true,
      language,
      executed: false,
      output: `[test-mode] ${language} validated (${script.length} chars)`,
      simulated: true,
    };
  }

  if (process.platform !== "darwin") {
    return {
      ok: false,
      language,
      executed: false,
      output: "",
      error: `macos_jxa_run 仅支持 macOS（当前平台：${process.platform}）`,
    };
  }

  const cliArgs = language === "JavaScript" ? ["-l", "JavaScript", "-e", script] : ["-e", script];
  try {
    const out = execFileSync("/usr/bin/osascript", cliArgs, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      ok: true,
      language,
      executed: true,
      output: out.trim(),
    };
  } catch (err) {
    return {
      ok: false,
      language,
      executed: false,
      output: "",
      error: err instanceof Error ? err.message.slice(0, 240) : "osascript 执行失败",
    };
  }
}
