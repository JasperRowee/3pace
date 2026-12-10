import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { Readable } from "node:stream";

const FETCH_PATH = "/api/v3/tools/execute/GMAIL_FETCH_EMAILS";

/**
 * Test-only wrapper for mock Composio servers: makes `GMAIL_FETCH_EMAILS` honour the Gmail search query the way real
 * Gmail does for the sent-mail sync. The heartbeat polls `in:sent …` first (to skip threads Jasper already replied
 * to); a mock that returns its inbox fixtures for EVERY query would make each inbox mail look already replied to.
 * `in:sent` queries get an empty mailbox; every other request reaches `handler` unchanged (its body replayed).
 */
export function gmailQueryAware(handler: RequestListener): RequestListener {
  return (req: IncomingMessage, res: ServerResponse) => {
    const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (req.method !== "POST" || pathname !== FETCH_PATH) return handler(req, res);
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      let query = "";
      try {
        query = String((JSON.parse(raw.toString("utf8")) as { arguments?: { query?: unknown } }).arguments?.query ?? "");
      } catch {
        query = "";
      }
      if (/\bin:sent\b/.test(query)) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ successful: true, data: { messages: [] } }));
        return;
      }
      const replay = Object.assign(Readable.from(raw.length ? [raw] : []), { method: req.method, url: req.url, headers: req.headers });
      handler(replay as unknown as IncomingMessage, res);
    });
  };
}
