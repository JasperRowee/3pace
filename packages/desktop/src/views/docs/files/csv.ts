/** Track 9: incremental RFC 4180 CSV/TSV parser for streaming huge files into a virtual grid. */
export class CsvStreamParser {
  private field = "";
  private row: string[] = [];
  private inQuotes = false;
  /** A quote seen inside quotes whose meaning (escape vs close) depends on the next char */
  private pendingQuote = false;
  private lastWasCR = false;

  constructor(private readonly delimiter: string = ",") {}

  push(text: string): string[][] {
    const rows: string[][] = [];
    const d = this.delimiter;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]!;
      if (this.pendingQuote) {
        this.pendingQuote = false;
        if (ch === '"') {
          this.field += '"';
          continue;
        }
        this.inQuotes = false;
      }
      if (this.inQuotes) {
        if (ch === '"') this.pendingQuote = true;
        else this.field += ch;
        continue;
      }
      if (this.lastWasCR) {
        this.lastWasCR = false;
        if (ch === "\n") continue;
      }
      if (ch === '"' && this.field === "") this.inQuotes = true;
      else if (ch === d) {
        this.row.push(this.field);
        this.field = "";
      } else if (ch === "\n" || ch === "\r") {
        this.row.push(this.field);
        rows.push(this.row);
        this.row = [];
        this.field = "";
        this.lastWasCR = ch === "\r";
      } else this.field += ch;
    }
    return rows;
  }

  flush(): string[][] {
    if (this.pendingQuote) {
      this.pendingQuote = false;
      this.inQuotes = false;
    }
    if (this.field === "" && this.row.length === 0) return [];
    this.row.push(this.field);
    const out = [this.row];
    this.row = [];
    this.field = "";
    return out;
  }
}

export function detectDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/, 1)[0] ?? "";
  const counts = (["\t", ";", ","] as const).map((d) => [d, firstLine.split(d).length - 1] as const);
  const best = counts.reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] > 0 ? best[0] : ",";
}
