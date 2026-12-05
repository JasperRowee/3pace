import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { DocItem, SheetCell, SheetTab } from "@3pace/shared";
import { makeId } from "../permissions.ts";

// ─── Minimal Zero-Dependency CRC32 + ZIP Writer/Reader ──────────────────────

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipWriteEntry {
  name: string;
  data: Buffer;
}

export function writeZip(entries: ZipWriteEntry[]): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/^\/+/, ""), "utf8");
    const uncompressed = entry.data;
    const compressed = deflateRawSync(uncompressed);
    const checksum = crc32(uncompressed);

    // Local File Header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // compression method: deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localChunks.push(localHeader, nameBuf, compressed);

    // Central Directory Header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // compression method: deflate
    centralHeader.writeUInt16LE(0, 12); // mod time
    centralHeader.writeUInt16LE(0, 14); // mod date
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attrs
    centralHeader.writeUInt32LE(0, 38); // external file attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central dir
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localChunks, centralDirBuf, eocd]);
}

export function readZip(buffer: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  if (buffer.length < 22) {
    throw new Error("Invalid ZIP archive: buffer too small");
  }

  // Locate End of Central Directory (0x06054b50) scanning backwards
  const minOffset = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let pos = buffer.length - 22; pos >= minOffset; pos -= 1) {
    if (buffer.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }

  if (eocdOffset !== -1) {
    const entryCount = buffer.readUInt16LE(eocdOffset + 10);
    const cdSize = buffer.readUInt32LE(eocdOffset + 12);
    const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
    const cdEnd = Math.min(buffer.length, cdOffset + cdSize);

    let cursor = cdOffset;
    for (let i = 0; i < entryCount && cursor + 46 <= cdEnd; i += 1) {
      if (buffer.readUInt32LE(cursor) !== 0x02014b50) break;
      const method = buffer.readUInt16LE(cursor + 10);
      const compSize = buffer.readUInt32LE(cursor + 20);
      const nameLen = buffer.readUInt16LE(cursor + 28);
      const extraLen = buffer.readUInt16LE(cursor + 30);
      const commentLen = buffer.readUInt16LE(cursor + 32);
      const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
      const name = buffer
        .subarray(cursor + 46, cursor + 46 + nameLen)
        .toString("utf8")
        .replace(/^\/+/, "");

      cursor += 46 + nameLen + extraLen + commentLen;

      if (localHeaderOffset + 30 > buffer.length) continue;
      if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compSize;
      if (dataEnd > buffer.length) continue;

      const slice = buffer.subarray(dataStart, dataEnd);
      if (method === 0) {
        files.set(name, Buffer.from(slice));
      } else if (method === 8) {
        files.set(name, inflateRawSync(slice));
      } else {
        throw new Error(`Unsupported ZIP compression method ${method} for entry ${name}`);
      }
    }
    return files;
  }

  // Fallback: scan local file headers sequentially
  let pos = 0;
  while (pos + 30 <= buffer.length && buffer.readUInt32LE(pos) === 0x04034b50) {
    const method = buffer.readUInt16LE(pos + 8);
    const compSize = buffer.readUInt32LE(pos + 18);
    const nameLen = buffer.readUInt16LE(pos + 26);
    const extraLen = buffer.readUInt16LE(pos + 28);
    const name = buffer
      .subarray(pos + 30, pos + 30 + nameLen)
      .toString("utf8")
      .replace(/^\/+/, "");
    const dataStart = pos + 30 + nameLen + extraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buffer.length) break;

    const slice = buffer.subarray(dataStart, dataEnd);
    if (method === 0) {
      files.set(name, Buffer.from(slice));
    } else if (method === 8) {
      files.set(name, inflateRawSync(slice));
    }
    pos = dataEnd;
  }

  return files;
}

// ─── XML Helpers & Excel Cell Coordinates ───────────────────────────────────

function stripInvalidXmlChars(raw: string): string {
  // Strip control chars disallowed in XML 1.0 (except TAB 0x09, LF 0x0A, CR 0x0D)
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

function xmlEscape(raw: string): string {
  return stripInvalidXmlChars(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function xmlUnescape(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return '"';
    if (ent === "apos") return "'";
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    }
    if (ent.startsWith("#")) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    }
    return "";
  });
}

function colIndexToLetter(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function cellRefToColIndex(ref: string): number | null {
  const match = ref.trim().match(/^([A-Za-z]+)\d+$/);
  if (!match?.[1]) return null;
  const letters = match[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function sanitizeSheetName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/?*[\]:]/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 31)
    .trim();
  return cleaned || "Sheet1";
}

function isStrictNumericString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) return false;
  const num = Number(trimmed);
  return Number.isFinite(num);
}

// ─── OOXML .xlsx Encoder ────────────────────────────────────────────────────

export function encodeXlsx(sheetName: string, columns: string[], rows: string[][]): Buffer {
  const safeSheetName = sanitizeSheetName(sheetName);
  const allRows: string[][] = [];
  if (columns.length > 0) {
    allRows.push(columns);
  }
  for (const r of rows) {
    allRows.push(r);
  }

  const rowsXml = allRows
    .map((row, rowIdx) => {
      const rNum = rowIdx + 1;
      const isHeaderRow = columns.length > 0 && rowIdx === 0;
      const cellsXml = row
        .map((rawVal, colIdx) => {
          const val = rawVal == null ? "" : String(rawVal);
          const ref = `${colIndexToLetter(colIdx)}${rNum}`;
          if (!isHeaderRow && val.startsWith("=") && val.length > 1) {
            return `<c r="${ref}"><f>${xmlEscape(val.slice(1))}</f></c>`;
          }
          if (!isHeaderRow && isStrictNumericString(val)) {
            return `<c r="${ref}"><v>${val.trim()}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(val)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rNum}">${cellsXml}</row>`;
    })
    .join("");

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${xmlEscape(safeSheetName)}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;

  return writeZip([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rootRelsXml, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(workbookRelsXml, "utf8") },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheet1Xml, "utf8") },
  ]);
}

// ─── OOXML .xlsx Decoder ────────────────────────────────────────────────────

function extractXmlAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = attrs.match(re);
  if (!m) return null;
  return m[1] ?? m[2] ?? null;
}

function extractAllTextTags(xmlFragment: string): string {
  const parts: string[] = [];
  const tRe = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g;
  let m: RegExpExecArray | null;
  while ((m = tRe.exec(xmlFragment)) !== null) {
    parts.push(xmlUnescape(m[1] ?? ""));
  }
  return parts.join("");
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    out.push(extractAllTextTags(m[1] ?? ""));
  }
  return out;
}

function resolveFirstWorksheetPath(files: Map<string, Buffer>): { sheetName: string; sheetPath: string } {
  let sheetName = "Sheet1";
  let firstRid: string | null = null;

  const wbBuf = files.get("xl/workbook.xml");
  if (wbBuf) {
    const wbXml = wbBuf.toString("utf8");
    const sheetMatch = wbXml.match(/<(?:\w+:)?sheet\b([^>]*)\/?>/);
    if (sheetMatch?.[1]) {
      const attrs = sheetMatch[1];
      const nameAttr = extractXmlAttr(attrs, "name");
      if (nameAttr) sheetName = xmlUnescape(nameAttr);
      firstRid = extractXmlAttr(attrs, "r:id") ?? extractXmlAttr(attrs, "id");
    }
  }

  if (firstRid) {
    const relsBuf = files.get("xl/_rels/workbook.xml.rels");
    if (relsBuf) {
      const relsXml = relsBuf.toString("utf8");
      const relRe = /<Relationship\b([^>]*)\/?>/g;
      let rm: RegExpExecArray | null;
      while ((rm = relRe.exec(relsXml)) !== null) {
        const attrs = rm[1] ?? "";
        if (extractXmlAttr(attrs, "Id") === firstRid) {
          const target = extractXmlAttr(attrs, "Target");
          if (target) {
            const normalized = target.replace(/^\/+/, "");
            const candidate = normalized.startsWith("xl/") ? normalized : `xl/${normalized}`;
            if (files.has(candidate)) {
              return { sheetName, sheetPath: candidate };
            }
          }
        }
      }
    }
  }

  if (files.has("xl/worksheets/sheet1.xml")) {
    return { sheetName, sheetPath: "xl/worksheets/sheet1.xml" };
  }

  for (const key of files.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
      return { sheetName, sheetPath: key };
    }
  }

  throw new Error("Invalid .xlsx file: worksheet XML not found");
}

export function decodeXlsx(buffer: Buffer): { sheetName: string; columns: string[]; rows: string[][] } {
  const files = readZip(buffer);
  const { sheetName, sheetPath } = resolveFirstWorksheetPath(files);

  const sstBuf = files.get("xl/sharedStrings.xml");
  const sharedStrings = sstBuf ? parseSharedStrings(sstBuf.toString("utf8")) : [];

  const sheetXml = files.get(sheetPath)!.toString("utf8");
  const parsedRows: string[][] = [];
  let maxCols = 0;

  const rowRe = /<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(sheetXml)) !== null) {
    const rowBody = rowMatch[1] ?? "";
    const rowValues: string[] = [];
    let seqCol = 0;

    const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? "";
      const inner = cellMatch[2] ?? "";
      const refAttr = extractXmlAttr(attrs, "r");
      const colIdx = refAttr ? (cellRefToColIndex(refAttr) ?? seqCol) : seqCol;
      seqCol = colIdx + 1;

      const cellType = extractXmlAttr(attrs, "t") ?? "";
      let value = "";

      if (cellType === "s") {
        const vMatch = inner.match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/);
        const idx = vMatch?.[1] !== undefined ? Number.parseInt(vMatch[1].trim(), 10) : Number.NaN;
        value = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length ? (sharedStrings[idx] ?? "") : "";
      } else if (cellType === "inlineStr") {
        const isMatch = inner.match(/<(?:\w+:)?is(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?is>/);
        value = extractAllTextTags(isMatch?.[1] ?? inner);
      } else if (cellType === "str" || cellType === "e") {
        const vMatch = inner.match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/);
        value = vMatch?.[1] !== undefined ? xmlUnescape(vMatch[1]) : "";
      } else if (cellType === "b") {
        const vMatch = inner.match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/);
        value = vMatch?.[1]?.trim() === "1" ? "TRUE" : "FALSE";
      } else {
        const fMatch = inner.match(/<(?:\w+:)?f(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?f>/);
        const vMatch = inner.match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/);
        if (fMatch?.[1] !== undefined && fMatch[1].trim()) {
          const formula = xmlUnescape(fMatch[1].trim());
          value = formula.startsWith("=") ? formula : `=${formula}`;
        } else if (vMatch?.[1] !== undefined) {
          value = xmlUnescape(vMatch[1].trim());
        }
      }

      while (rowValues.length < colIdx) {
        rowValues.push("");
      }
      rowValues[colIdx] = value;
    }

    if (rowValues.length > maxCols) maxCols = rowValues.length;
    parsedRows.push(rowValues);
  }

  const normalizedRows = parsedRows.map((r) => {
    if (r.length >= maxCols) return r;
    return [...r, ...Array<string>(maxCols - r.length).fill("")];
  });

  if (normalizedRows.length === 0) {
    return { sheetName, columns: [], rows: [] };
  }

  return {
    sheetName,
    columns: normalizedRows[0]!,
    rows: normalizedRows.slice(1),
  };
}

// ─── RFC 4180 CSV Parser ────────────────────────────────────────────────────

export function parseCsvText(rawText: string): { columns: string[]; rows: string[][] } {
  const text = rawText.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      row.push(field);
      field = "";
      records.push(row);
      row = [];
      if (text[i + 1] === "\n") i += 1;
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      records.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  // Drop trailing completely empty lines
  while (records.length > 0 && records[records.length - 1]!.every((c) => c === "")) {
    records.pop();
  }

  if (records.length === 0) return { columns: [], rows: [] };
  const maxCols = records.reduce((acc, r) => Math.max(acc, r.length), 0);
  const padded = records.map((r) => (r.length < maxCols ? [...r, ...Array<string>(maxCols - r.length).fill("")] : r));
  return {
    columns: padded[0]!,
    rows: padded.slice(1),
  };
}

// ─── 3pace Sheet Doc Conversion Helpers ─────────────────────────────────────

export function extractSheetDataFromDoc(
  doc: DocItem,
  sheetIndex = 0,
): { sheetName: string; columns: string[]; rows: string[][] } {
  if (Array.isArray(doc.sheets) && doc.sheets.length > 0) {
    const tab = doc.sheets[Math.max(0, Math.min(sheetIndex, doc.sheets.length - 1))]!;
    const rawRows = (tab.rows ?? []).map((r) => r.map((c) => String(c?.raw ?? "")));
    const maxCols = rawRows.reduce((acc, r) => Math.max(acc, r.length), 0);
    const padded = rawRows.map((r) => (r.length < maxCols ? [...r, ...Array<string>(maxCols - r.length).fill("")] : r));
    return {
      sheetName: tab.title || doc.title || "Sheet1",
      columns: padded[0] ?? [],
      rows: padded.slice(1),
    };
  }

  // Graceful fallback: parse CSV text from doc.content
  const parsed = parseCsvText(doc.content ?? "");
  return {
    sheetName: doc.title || "Sheet1",
    columns: parsed.columns,
    rows: parsed.rows,
  };
}

export function buildSheetTabFromParsed(
  sheetName: string,
  columns: string[],
  rows: string[][],
): SheetTab {
  const headerCells: SheetCell[] = columns.map((col) => ({
    raw: col,
    align: "center",
    bold: true,
    tone: "subtle",
  }));
  const dataRows: SheetCell[][] = rows.map((row) =>
    row.map((val) => ({
      raw: val,
    })),
  );
  const allRows: SheetCell[][] = headerCells.length > 0 ? [headerCells, ...dataRows] : dataRows;
  if (allRows.length === 0) {
    allRows.push([{ raw: "" }]);
  }
  return {
    id: makeId("tab"),
    title: sanitizeSheetName(sheetName),
    frozenRows: 1,
    frozenCols: 0,
    colWidths: {},
    rows: allRows,
  };
}

export function parseXlsxOrCsvPayload(input: {
  base64: string;
  filename?: string;
}): { sheetName: string; columns: string[]; rows: string[][]; format: "xlsx" | "csv" } {
  const raw = String(input.base64 ?? "").trim();
  const cleanPayload = raw.includes(",") && /^data:[^;]+;base64,/i.test(raw)
    ? raw.slice(raw.indexOf(",") + 1)
    : raw;
  const filename = (input.filename ?? "").trim();
  const isExplicitCsv = /\.csv$/i.test(filename);
  const stem = filename ? filename.replace(/\.(xlsx|csv)$/i, "").trim() : "Sheet1";

  // Detect raw plain-text CSV directly passed (contains newline or comma and not valid base64 ZIP)
  const looksLikeRawCsv =
    isExplicitCsv && (/[\r\n,]/.test(cleanPayload) && !/^[A-Za-z0-9+/=\s]+$/.test(cleanPayload));
  if (looksLikeRawCsv) {
    const parsed = parseCsvText(cleanPayload);
    return { sheetName: stem || "Sheet1", ...parsed, format: "csv" };
  }

  const buf = Buffer.from(cleanPayload, "base64");
  const isZipMagic =
    buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;

  if (!isExplicitCsv && isZipMagic) {
    const decoded = decodeXlsx(buf);
    return { ...decoded, format: "xlsx" };
  }

  // Treat as CSV (either base64-encoded UTF-8 CSV or raw UTF-8 CSV)
  const csvText =
    /^[A-Za-z0-9+/=\s]+$/.test(cleanPayload) && buf.length > 0
      ? buf.toString("utf8")
      : cleanPayload;
  const parsed = parseCsvText(csvText);
  return { sheetName: stem || "Sheet1", ...parsed, format: "csv" };
}
