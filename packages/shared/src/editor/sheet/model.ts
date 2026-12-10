import { SHEET_FILLS, SHEET_INKS, type SheetCell, type SheetFill, type SheetInk, type SheetTab } from "../../models.ts";

export const isSheetInk = (v: unknown): v is SheetInk => typeof v === "string" && (SHEET_INKS as readonly string[]).includes(v);
export const isSheetFill = (v: unknown): v is SheetFill => typeof v === "string" && (SHEET_FILLS as readonly string[]).includes(v);

function hexToHsl(hex: string): { h: number; s: number; l: number } | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const full = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return { h, s, l };
}

type Semantic = "ok" | "warn" | "danger" | null;
function semanticOf(h: number, s: number): Semantic {
  if (s < 0.25) return null;
  if (h < 20 || h >= 330) return "danger";
  if (h < 65) return "warn";
  if (h < 170) return "ok";
  return null; // blues / purples are not a semantic colour in 3pace: fall back to neutral ink
}

/** Legacy hex text colour → monochrome / semantic ink token. */
export function inkFromHex(hex: string): SheetInk | undefined {
  if (isSheetInk(hex)) return hex;
  const c = hexToHsl(hex);
  if (!c) return undefined;
  const sem = semanticOf(c.h, c.s);
  if (sem) return sem === "ok" ? "status-ok" : sem === "warn" ? "status-warn" : "status-danger";
  return c.l < 0.3 ? "ink-primary" : c.l < 0.62 ? "ink-secondary" : "ink-tertiary";
}

/** Legacy hex fill → neutral / soft semantic fill token. */
export function fillFromHex(hex: string): SheetFill | undefined {
  if (isSheetFill(hex)) return hex;
  const c = hexToHsl(hex);
  if (!c) return undefined;
  const sem = semanticOf(c.h, c.s);
  if (sem) return sem === "ok" ? "ok-soft" : sem === "warn" ? "warn-soft" : "danger-soft";
  if (c.l > 0.97) return "none";
  return c.l > 0.93 ? "subtle" : c.l > 0.88 ? "card" : "raised";
}

/** Normalises legacy (hex) colours onto tokens; returns the same objects when nothing changes. */
export function migrateSheetColors(tabs: SheetTab[]): SheetTab[] {
  return tabs.map((tab) => {
    let changed = false;
    const rows = tab.rows.map((row) =>
      row.map((cell) => {
        const tc = (cell as { textColor?: unknown }).textColor;
        const bc = (cell as { bgColor?: unknown }).bgColor;
        if ((tc === undefined || isSheetInk(tc)) && (bc === undefined || isSheetFill(bc))) return cell;
        changed = true;
        const next: SheetCell = { ...cell };
        if (tc !== undefined && !isSheetInk(tc)) {
          const ink = typeof tc === "string" ? inkFromHex(tc) : undefined;
          if (ink) next.textColor = ink;
          else delete next.textColor;
        }
        if (bc !== undefined && !isSheetFill(bc)) {
          const fill = typeof bc === "string" ? fillFromHex(bc) : undefined;
          if (fill && fill !== "none") next.bgColor = fill;
          else delete next.bgColor;
        }
        return next;
      }),
    );
    return changed ? { ...tab, rows } : tab;
  });
}

export function cloneTab(tab: SheetTab): SheetTab {
  return JSON.parse(JSON.stringify(tab)) as SheetTab;
}

export function usedSize(tab: SheetTab): { rows: number; cols: number } {
  let cols = 0;
  for (const row of tab.rows) if (row.length > cols) cols = row.length;
  return { rows: tab.rows.length, cols };
}
