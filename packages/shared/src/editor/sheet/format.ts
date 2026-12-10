import type { CellFormat, SheetDisplayFormat } from "../../models.ts";
import { SheetError, numToText, serialToDate, type Scalar } from "./values.ts";

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fixed(n: number, decimals: number, grouping: boolean): string {
  const neg = n < 0;
  const s = Math.abs(n).toFixed(decimals);
  const [i, f] = s.split(".");
  const body = (grouping ? group(i!) : i!) + (f ? `.${f}` : "");
  return neg && Number(s) !== 0 ? `-${body}` : body;
}

/** Round for plain display: at most 4 decimals (legacy behaviour), 15 significant digits. */
function plainNumber(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  const r = Math.round(n * 1e4) / 1e4;
  return numToText(r);
}

export function serialToDateText(serial: number, withTime = false): string {
  const { y, m, d } = serialToDate(serial);
  const base = `${y}-${pad(m)}-${pad(d)}`;
  if (!withTime) return base;
  const secs = Math.round((serial - Math.floor(serial)) * 86400);
  return `${base} ${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}`;
}

export type AnyDisplayFormat = SheetDisplayFormat | CellFormat;

/** Display text for a computed value under a cell display format. */
export function formatDisplay(v: Scalar, format: AnyDisplayFormat | undefined = "plain"): string {
  if (v === null) return "";
  if (v instanceof SheetError) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") return v;
  switch (format) {
    case "number":
      return fixed(v, Math.abs(v % 1) > 0 ? 2 : 0, true);
    case "decimal":
      return fixed(v, 2, true);
    case "percent":
      return `${numToText(Math.round(v * 100 * 100) / 100)}%`;
    case "currency_cny":
      return `${v < 0 ? "-" : ""}¥${fixed(Math.abs(v), 2, true)}`;
    case "currency_usd":
      return `${v < 0 ? "-" : ""}$${fixed(Math.abs(v), 2, true)}`;
    case "date":
      return serialToDateText(v);
    case "datetime":
      return serialToDateText(v, true);
    default:
      return plainNumber(v);
  }
}

/** Excel TEXT(value, pattern) for common numeric / percent / date patterns. */
export function formatWithPattern(n: number, pattern: string): string {
  if (/[yd]|m{1,4}(?![^"]*0)/i.test(pattern) && !/[0#]/.test(pattern)) {
    const { y, m, d } = serialToDate(n);
    const secs = Math.round((n - Math.floor(n)) * 86400);
    return pattern
      .replace(/yyyy/gi, String(y))
      .replace(/yy/gi, pad(y % 100))
      .replace(/hh/gi, pad(Math.floor(secs / 3600)))
      .replace(/ss/gi, pad(secs % 60))
      .replace(/mm/gi, pad(m))
      .replace(/(?<![a-z])m(?![a-z])/gi, String(m))
      .replace(/dd/gi, pad(d))
      .replace(/(?<![a-z])d(?![a-z])/gi, String(d));
  }
  const m = /[#0,]+(\.[#0]+)?%?/.exec(pattern);
  if (!m) return pattern;
  const spec = m[0];
  const percent = spec.endsWith("%");
  const value = percent ? n * 100 : n;
  const decimals = m[1] ? m[1].length - 1 : 0;
  const grouping = spec.includes(",");
  const intZeros = (spec.split(".")[0]!.match(/0/g) ?? []).length;
  let body = fixed(value, decimals, grouping);
  if (intZeros > 1) {
    const neg = body.startsWith("-");
    const [i, f] = (neg ? body.slice(1) : body).split(".");
    body = `${neg ? "-" : ""}${i!.padStart(intZeros, "0")}${f !== undefined ? `.${f}` : ""}`;
  }
  return pattern.replace(spec, body + (percent ? "%" : ""));
}
