/**
 * Logical CSV record boundaries for the paged / sliding-window CSV preview. A physical newline inside a quoted field
 * is NOT a record boundary, so the window can only be cut where this scanner — fed the file's pages in order, with
 * its state carried from page to page — says a record starts. Mirrors `parseCsvPreview` (RFC 4180: a quote opens a
 * field only at its start, `""` inside quotes is an escaped quote, CR / LF / CRLF end a record).
 */
export interface CsvScanState {
  inQuotes: boolean;
  /** a closing quote was the last char seen (a following `"` makes it an escaped quote) */
  quoteClosed: boolean;
  fieldEmpty: boolean;
  /** a record ended on `\r` at the very end of the previous page (a leading `\n` belongs to it) */
  pendingCR: boolean;
  /** the previous page ended exactly at the end of a record */
  atRecordStart: boolean;
}

export const CSV_SCAN_START: CsvScanState = { inQuotes: false, quoteClosed: false, fieldEmpty: true, pendingCR: false, atRecordStart: true };

export interface CsvPageScan {
  /** char index of the first logical record that starts inside this page (0 = page start), -1 if none */
  firstRecordStart: number;
  /** char index of the first record start after a terminator in this page (ignores a record starting at 0), -1 if none */
  firstRecordAfterBreak: number;
  state: CsvScanState;
}

export function scanCsvPage(text: string, delimiter: string, prev: CsvScanState): CsvPageScan {
  let { inQuotes, quoteClosed, fieldEmpty } = prev;
  let pendingCR = false;
  let firstAfter = -1;
  let i = 0;
  let startsAtZero = prev.atRecordStart && !prev.pendingCR;
  if (prev.pendingCR) {
    if (text.length === 0) return { firstRecordStart: -1, firstRecordAfterBreak: -1, state: prev };
    if (text[0] === "\n") {
      i = 1;
      if (text.length > 1) firstAfter = 1;
    } else startsAtZero = true;
  }
  let endsAtRecordStart = prev.atRecordStart && !prev.pendingCR && text.length === 0;
  if (prev.pendingCR && text.length === 1 && text[0] === "\n") endsAtRecordStart = true;
  for (; i < text.length; i += 1) {
    const ch = text[i]!;
    endsAtRecordStart = false;
    if (inQuotes) {
      if (ch === '"') {
        inQuotes = false;
        quoteClosed = true;
      }
      continue;
    }
    if (quoteClosed && ch === '"') {
      // `""` inside a quoted field: still inside the quotes
      inQuotes = true;
      quoteClosed = false;
      continue;
    }
    quoteClosed = false;
    if (ch === '"' && fieldEmpty) {
      inQuotes = true;
      fieldEmpty = false;
      continue;
    }
    if (ch === delimiter) {
      fieldEmpty = true;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      fieldEmpty = true;
      if (ch === "\r") {
        if (i + 1 === text.length) {
          pendingCR = true;
          break;
        }
        if (text[i + 1] === "\n") i += 1;
      }
      if (i + 1 < text.length) {
        if (firstAfter < 0) firstAfter = i + 1;
      } else endsAtRecordStart = true;
      continue;
    }
    fieldEmpty = false;
  }
  return {
    firstRecordStart: startsAtZero && text.length > 0 ? 0 : firstAfter,
    firstRecordAfterBreak: firstAfter,
    state: { inQuotes, quoteClosed, fieldEmpty, pendingCR, atRecordStart: endsAtRecordStart },
  };
}
