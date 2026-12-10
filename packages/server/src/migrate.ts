import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AiEngineId, Bot, DocItem, Group, MiniAppItem, SheetCell, SheetTab } from "@3pace/shared";
import type { ThreePaceStore } from "./db.ts";
import { makeId } from "./permissions.ts";

/**
 * STRICTLY READ-ONLY importer for local workspace JSON/CSV backups.
 * Never writes, modifies, renames, or deletes any file in sourceDir!
 */
export interface WorkspaceImportOptions {
  sourceDir?: string;
  dryRun?: boolean;
  maxCsvDocs?: number;
}

export interface WorkspaceImportResult {
  ok: boolean;
  dryRun: boolean;
  sourceDir: string;
  importedBots: number;
  importedGroups: number;
  importedMiniApps: number;
  importedDocs: number;
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function normalizeEngine(raw?: string): AiEngineId {
  const s = (raw || "").toLowerCase();
  if (s.includes("claude")) return "claude";
  if (s.includes("gemini")) return "gemini";
  if (s.includes("openai")) return "openai";
  return "codex";
}

export function parseCsvToSheetTab(csvText: string, title: string): SheetTab {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"' && csvText[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell); cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && csvText[i + 1] === "\n") i += 1;
      row.push(cell); cell = "";
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((v) => v.length > 0)) rows.push(row);
  }

  const maxCols = Math.max(1, ...rows.map((r) => r.length));
  const sheetRows: SheetCell[][] = rows.slice(0, 200).map((r, rIdx) =>
    Array.from({ length: maxCols }, (_, cIdx) => {
      const raw = (r[cIdx] ?? "").trim();
      const isFormula = raw.startsWith("=");
      const isNumeric = !isFormula && /^-?\$?[\d,]+(\.\d+)?%?$/.test(raw);
      return {
        raw,
        bold: rIdx === 0,
        align: rIdx === 0 ? "center" : (isNumeric || isFormula ? "right" : "left"),
        format: raw.endsWith("%") ? "percent" : raw.startsWith("$") ? "currency_usd" : (isNumeric ? "number" : "plain"),
      };
    }),
  );

  return {
    id: makeId("tab"),
    title,
    frozenRows: 1,
    frozenCols: 0,
    colWidths: {},
    rows: sheetRows.length > 0 ? sheetRows : [[{ raw: "" }]],
  };
}

function collectCsvFilesReadOnly(rootDir: string, limit: number): string[] {
  const out: string[] = [];
  if (!fs.existsSync(rootDir)) return out;
  function walk(dir: string, depth: number) {
    if (depth > 5 || out.length >= limit) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= limit) return;
      if (entry.name.startsWith(".")) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".csv")) out.push(abs);
    }
  }
  walk(rootDir, 0);
  return out;
}

export function importWorkspaceBackupReadOnly(store: ThreePaceStore, opts: WorkspaceImportOptions = {}): WorkspaceImportResult {
  const sourceDir = opts.sourceDir ? path.resolve(opts.sourceDir) : path.join(os.homedir(), ".3pace", "backup");
  const dryRun = Boolean(opts.dryRun);
  const maxCsvDocs = opts.maxCsvDocs ?? 24;

  const rawBotsParsed = readJsonSafe<unknown>(path.join(sourceDir, "bots.json"));
  const rawBots: Array<Record<string, unknown>> = Array.isArray(rawBotsParsed)
    ? rawBotsParsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    : [];
  const rawGroupsParsed = readJsonSafe<unknown>(path.join(sourceDir, "groups.json"));
  const rawGroups: Array<Record<string, unknown>> = Array.isArray(rawGroupsParsed)
    ? rawGroupsParsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    : [];

  const rawApps: Array<Record<string, unknown>> = [];
  const flatApps = readJsonSafe<Array<Record<string, unknown>>>(path.join(sourceDir, "mini-apps.json"));
  if (Array.isArray(flatApps)) rawApps.push(...flatApps);
  const appsDir = path.join(sourceDir, "mini-apps");
  if (fs.existsSync(appsDir)) {
    try {
      for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const appJson = readJsonSafe<Record<string, unknown>>(path.join(appsDir, entry.name, "app.json"));
        if (appJson) rawApps.push(appJson);
      }
    } catch { /* ignore unreadable dir */ }
  }

  const csvPaths = collectCsvFilesReadOnly(path.join(sourceDir, "workbench", "项目"), maxCsvDocs);

  let importedBots = 0;
  let importedGroups = 0;
  let importedMiniApps = 0;
  let importedDocs = 0;

  const applyToSnap = (snap: ReturnType<ThreePaceStore["getSnapshot"]>) => {
    const now = Date.now();
    const botIdMap = new Map<string, string>();

    for (const rb of rawBots) {
      const name = String(rb.name ?? "").trim();
      const origId = String(rb.id ?? "");
      if (!name) continue;
      const existing = snap.bots.find((b) => b.id === `imp_${origId}` || b.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        if (origId) botIdMap.set(origId, existing.id);
        continue;
      }
      const id = origId ? `imp_${origId}` : makeId("bot");
      const dmThreadId = `thr_dm_${id}`;
      const sel = (rb.modelSelection as Record<string, unknown> | undefined) ?? {};
      const bot: Bot = {
        id, name, title: String(rb.title ?? rb.description ?? "Imported Bot"),
        ownerId: snap.me.id, ownerName: snap.me.name, ownerDeviceName: snap.me.deviceName,
        avatarShape: typeof rb.avatarShape === "string" ? rb.avatarShape : "round",
        avatarColor: typeof rb.avatarColor === "string" ? rb.avatarColor : "#6366f1",
        engine: normalizeEngine(String(sel.instanceId ?? "")),
        model: String(sel.model ?? "gpt-5.3-codex"),
        memoryGeneral: String(rb.description ?? ""),
        memoryOwnerPrivate: "",
        systemPrompt: String(rb.soul ?? `你是 ${name}`),
        callPolicy: {
          allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true,
          allowShellExecution: true, allowMiniAppWrite: true, allowBrowserControl: true,
          allowOsControl: true, exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [], busy: false, currentActivity: null, dmThreadId, createdAt: now,
      };
      snap.bots.push(bot);
      snap.threads.push({
        id: dmThreadId, kind: "bot_dm", targetId: id, title: name, subtitle: bot.title,
        pinned: false, hidden: true, unreadCount: 0, lastMessagePreview: "从备份导入", lastMessageAt: now,
      });
      snap.messagesByThread[dmThreadId] = [];
      if (origId) botIdMap.set(origId, id);
      importedBots += 1;
    }

    for (const rg of rawGroups) {
      const name = String(rg.name ?? "").trim();
      const origId = String(rg.id ?? "");
      if (!name) continue;
      if (snap.groups.some((g) => g.id === `imp_${origId}` || g.name.toLowerCase() === name.toLowerCase())) continue;
      const id = origId ? `imp_${origId}` : makeId("grp");
      const threadId = `thr_${id}`;
      const rawMembers = Array.isArray(rg.memberIds) ? rg.memberIds.map(String) : [];
      const memberBotIds = rawMembers.map((m) => botIdMap.get(m)).filter((x): x is string => Boolean(x));
      const dr = rg.defaultResponder as { kind?: string; botId?: string } | undefined;
      const mappedDrBot = dr?.botId ? botIdMap.get(dr.botId) : undefined;
      const group: Group = {
        id, name, projectId: null, memberFriendIds: [], memberBotIds,
        defaultResponder: mappedDrBot ? { kind: "bot", botId: mappedDrBot } : { kind: "auto" },
        workflowMode: "chat", threadId, createdAt: now,
      };
      snap.groups.push(group);
      snap.threads.push({
        id: threadId, kind: "group", targetId: id, title: name,
        subtitle: `${memberBotIds.length} Bot · 备份导入`, pinned: false, hidden: false,
        unreadCount: 0, lastMessagePreview: "从备份导入群组", lastMessageAt: now,
      });
      snap.messagesByThread[threadId] = [];
      importedGroups += 1;
    }

    for (const ra of rawApps) {
      const name = String(ra.name ?? "").trim();
      const origId = String(ra.id ?? "");
      if (!name) continue;
      if (snap.miniApps.some((a) => a.id === `imp_${origId}` || a.name.toLowerCase() === name.toLowerCase())) continue;
      const app: MiniAppItem = {
        id: origId ? `imp_${origId}` : makeId("app"),
        name, description: String(ra.description ?? "从备份导入"),
        kind: ra.kind === "html" ? "html" : "url",
        url: typeof ra.url === "string" ? ra.url : undefined,
        htmlContent: typeof ra.htmlContent === "string" ? ra.htmlContent : undefined,
        readDefaultAllow: true, writeRequiresConfirmCard: true, sessionSignedIn: true, updatedAt: now,
      };
      snap.miniApps.push(app);
      importedMiniApps += 1;
    }

    for (const csvPath of csvPaths) {
      const baseName = path.basename(csvPath, ".csv");
      const title = baseName || "Imported Sheet";
      if (snap.docs.some((d) => d.title === title && d.kind === "sheet")) continue;
      try {
        const csvText = fs.readFileSync(csvPath, "utf8");
        const tab = parseCsvToSheetTab(csvText, title);
        const doc: DocItem = {
          id: makeId("doc"), title, kind: "sheet",
          ownerId: snap.me.id, ownerName: snap.me.name, projectId: null, groupId: null,
          visibility: "private", grants: [], content: csvText.slice(0, 2000),
          sheets: [tab], createdBy: "person", createdByBotId: null, createdAt: now, updatedAt: now,
        };
        snap.docs.unshift(doc);
        importedDocs += 1;
      } catch { /* skip unreadable csv */ }
    }
  };

  if (dryRun) {
    applyToSnap(store.getSnapshot());
  } else {
    store.mutate("workspace_backup_imported", (snap) => { applyToSnap(snap); });
  }

  return { ok: true, dryRun, sourceDir, importedBots, importedGroups, importedMiniApps, importedDocs };
}
