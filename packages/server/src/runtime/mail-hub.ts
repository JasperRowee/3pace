import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";

export interface ImapAccountConfig {
  id: string;
  provider: "gmail" | "icloud" | "qq" | "163" | "outlook" | "custom";
  label: string;
  email: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  password: string;
  createdAt: number;
  lastSyncAt?: number;
  lastError?: string;
}

export interface MailAttachmentMeta {
  filename: string;
  contentType: string;
  sizeBytes?: number;
}

export interface MailAttachmentPayload {
  filename: string;
  contentBase64: string;
  contentType: string;
}

export interface ImapEmailMessage {
  id: string;
  accountId: string;
  accountEmail: string;
  uid: number;
  from: string;
  fromName: string;
  fromEmail: string;
  to: string;
  subject: string;
  date: string;
  timestampMs: number;
  plainBody: string;
  htmlBody: string;
  isSent: boolean;
  read?: boolean;
  attachments?: MailAttachmentMeta[];
}

export interface CollabEntry {
  id: string;
  conversationKey: string;
  kind: "user_note" | "bot_reply" | "bot_draft";
  botId?: string;
  botName?: string;
  content: string;
  timestampMs: number;
  draft?: {
    fromAccount: string;
    to: string;
    subject: string;
    body: string;
    status: "draft" | "sent";
    sentAt?: number;
  };
}

export interface MailSignatureRecord {
  accountKey: string; // "default" | "gmail" | imap accountId
  enabled: boolean;
  html: string; // Rich HTML signature (may contain <img src="data:image/..."> or https:// URLs)
  updatedAt: number;
}

interface HubState {
  accounts: ImapAccountConfig[];
  imapMessages: ImapEmailMessage[];
  collab: CollabEntry[];
}

function mailHubFile(dataDir: string): string {
  return path.join(dataDir, "mail-hub", "mail-hub.json");
}

function mailSignaturesFile(dataDir: string): string {
  return path.join(dataDir, "mail-hub-signatures.json");
}

function loadMailSignatures(dataDir: string): MailSignatureRecord[] {
  const file = mailSignaturesFile(dataDir);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is MailSignatureRecord =>
            Boolean(item && typeof item === "object" && typeof (item as MailSignatureRecord).accountKey === "string"),
        );
      }
      if (parsed && typeof parsed === "object" && Array.isArray((parsed as { signatures?: unknown }).signatures)) {
        return ((parsed as { signatures: unknown[] }).signatures).filter(
          (item): item is MailSignatureRecord =>
            Boolean(item && typeof item === "object" && typeof (item as MailSignatureRecord).accountKey === "string"),
        );
      }
    }
  } catch {
    // ignore corrupt signature file
  }
  return [];
}

function saveMailSignatures(dataDir: string, signatures: MailSignatureRecord[]): void {
  const file = mailSignaturesFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(signatures, null, 2), "utf8");
}

export function resolveEffectiveMailSignature(
  dataDir: string,
  accountKey: string,
): MailSignatureRecord | null {
  const signatures = loadMailSignatures(dataDir);
  const key = (accountKey || "").trim();
  if (key) {
    const exact = signatures.find((s) => s.accountKey === key);
    if (exact && exact.enabled && exact.html.trim().length > 0) {
      return exact;
    }
  }
  if (key !== "default") {
    const fallback = signatures.find((s) => s.accountKey === "default");
    if (fallback && fallback.enabled && fallback.html.trim().length > 0) {
      return fallback;
    }
  }
  return null;
}

function escapeHtmlForMail(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildHtmlEmailWithSignature(plainBody: string, signatureHtml: string): string {
  const bodyHtml = escapeHtmlForMail(plainBody).replace(/\r?\n/g, "<br/>");
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.65;color:#18181b;">${bodyHtml}</div><div style="margin-top:16px;">${signatureHtml}</div>`;
}

function loadState(dataDir: string): HubState {
  const file = mailHubFile(dataDir);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<HubState>;
      return {
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        imapMessages: Array.isArray(parsed.imapMessages) ? parsed.imapMessages : [],
        collab: Array.isArray(parsed.collab) ? parsed.collab : [],
      };
    }
  } catch {
    // ignore corrupt state
  }
  return { accounts: [], imapMessages: [], collab: [] };
}

function saveState(dataDir: string, state: HubState): void {
  const file = mailHubFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2), "utf8");
}

function sanitizeAccount(acc: ImapAccountConfig) {
  const { password: _pw, ...safe } = acc;
  return { ...safe, hasPassword: Boolean(_pw) };
}

/* -------------------------------------------------------------------------- */
/* Minimal Native TLS IMAP Client (Zero external dependencies!)               */
/* -------------------------------------------------------------------------- */

function imapQuote(str: string): string {
  return `"${str.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

class MiniImapClient {
  private socket!: tls.TLSSocket;
  private buffer = "";
  private tagCounter = 1;

  async connect(host: string, port: number, timeoutMs = 12000): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.socket?.destroy();
        reject(new Error(`IMAP 连接超时 (${host}:${port})`));
      }, timeoutMs);

      this.socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false }, () => {
        // wait for server greeting
      });

      const onData = (chunk: Buffer) => {
        this.buffer += chunk.toString("latin1");
        if (this.buffer.includes("\r\n")) {
          clearTimeout(timer);
          this.socket.off("data", onData);
          this.socket.off("error", onErr);
          const idx = this.buffer.indexOf("\r\n");
          this.buffer = this.buffer.slice(idx + 2);
          resolve();
        }
      };
      const onErr = (err: Error) => {
        clearTimeout(timer);
        this.socket.off("data", onData);
        reject(err);
      };
      this.socket.on("data", onData);
      this.socket.on("error", onErr);
    });
  }

  async command(cmd: string, timeoutMs = 15000): Promise<string> {
    const tag = `A${String(this.tagCounter++).padStart(4, "0")}`;
    return await new Promise<string>((resolve, reject) => {
      let acc = this.buffer;
      this.buffer = "";
      const timer = setTimeout(() => {
        this.socket.off("data", onData);
        reject(new Error(`IMAP 命令超时: ${cmd.split(" ")[0]}`));
      }, timeoutMs);

      const finishRegex = new RegExp(`(?:^|\\r\\n)${tag} (OK|NO|BAD)[^\\r\\n]*\\r\\n`);
      const check = () => {
        const m = acc.match(finishRegex);
        if (m && m.index !== undefined) {
          clearTimeout(timer);
          this.socket.off("data", onData);
          const endIdx = m.index + m[0].length;
          this.buffer = acc.slice(endIdx);
          const status = m[1];
          const resp = acc.slice(0, endIdx);
          if (status === "OK") resolve(resp);
          else reject(new Error(m[0].trim()));
        }
      };

      const onData = (chunk: Buffer) => {
        acc += chunk.toString("latin1");
        check();
      };

      this.socket.on("data", onData);
      this.socket.write(`${tag} ${cmd}\r\n`);
      check();
    });
  }

  close() {
    try {
      this.socket?.end();
      this.socket?.destroy();
    } catch {
      // ignore
    }
  }
}

/* -------------------------------------------------------------------------- */
/* RFC2047 + MIME Parser (Extracts full untruncated text/html + text/plain)   */
/* -------------------------------------------------------------------------- */

function decodeQuotedPrintable(input: string): Buffer {
  const cleaned = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function decodeRfc2047(raw: string): string {
  return raw.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_m, _charset, enc, payload) => {
    try {
      if (String(enc).toUpperCase() === "B") {
        return Buffer.from(payload, "base64").toString("utf8");
      }
      return decodeQuotedPrintable(String(payload).replace(/_/g, " ")).toString("utf8");
    } catch {
      return payload;
    }
  });
}

function parseAddress(raw: string): { name: string; email: string } {
  const decoded = decodeRfc2047(raw || "").trim();
  const angle = decoded.match(/^"?([^"<]+?)"?\s*<([^>]+)>$/);
  if (angle) {
    return { name: angle[1]!.trim() || angle[2]!.trim(), email: angle[2]!.trim().toLowerCase() };
  }
  if (decoded.includes("@")) {
    return { name: decoded.split("@")[0] || decoded, email: decoded.toLowerCase() };
  }
  return { name: decoded || "未知发件人", email: decoded.toLowerCase() };
}

function splitHeadersAndBody(raw: string): { headers: Record<string, string>; body: string } {
  const sep = raw.indexOf("\r\n\r\n");
  const sepLf = sep >= 0 ? sep : raw.indexOf("\n\n");
  const headStr = sepLf >= 0 ? raw.slice(0, sepLf) : raw;
  const body = sepLf >= 0 ? raw.slice(sepLf + (sep >= 0 ? 4 : 2)) : "";
  const unfolded = headStr.replace(/\r?\n[ \t]+/g, " ");
  const headers: Record<string, string> = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = line.slice(idx + 1).trim();
      headers[k] = v;
    }
  }
  return { headers, body };
}

function decodePartBody(body: string, transferEncoding: string): string {
  const enc = (transferEncoding || "").toLowerCase().trim();
  if (enc === "base64") {
    try {
      return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
    } catch {
      return body;
    }
  }
  if (enc === "quoted-printable") {
    return decodeQuotedPrintable(body).toString("utf8");
  }
  return Buffer.from(body, "latin1").toString("utf8");
}

function extractMimeParts(
  raw: string,
  out: { plain: string; html: string; attachments: MailAttachmentMeta[] },
  depth = 0,
): void {
  if (depth > 6) return;
  const { headers, body } = splitHeadersAndBody(raw);
  const ct = headers["content-type"] || "text/plain";
  const cd = headers["content-disposition"] || "";
  const cte = headers["content-transfer-encoding"] || "";
  const boundaryMatch = ct.match(/boundary="?([^";\r\n]+)"?/i);
  if (/multipart\//i.test(ct) && boundaryMatch) {
    const boundary = boundaryMatch[1]!;
    const parts = body.split(`--${boundary}`);
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed || trimmed === "--") continue;
      extractMimeParts(part.replace(/^\r?\n/, ""), out, depth + 1);
    }
    return;
  }

  const filenameMatch =
    cd.match(/filename\*?=(?:"([^"]+)"|([^;\r\n]+))/i) ||
    ct.match(/name\*?=(?:"([^"]+)"|([^;\r\n]+))/i);
  const isAttachment =
    /attachment/i.test(cd) ||
    (Boolean(filenameMatch) && !/^text\/(?:plain|html)/i.test(ct.trim()));

  if (isAttachment) {
    const rawName = (filenameMatch?.[1] || filenameMatch?.[2] || "attachment").trim().replace(/^UTF-8''/i, "");
    let filename = decodeRfc2047(rawName);
    try {
      if (/%[0-9A-Fa-f]{2}/.test(filename)) filename = decodeURIComponent(filename);
    } catch {
      // keep raw
    }
    const contentType = ct.split(";")[0]?.trim() || "application/octet-stream";
    const cleanB64 = cte.toLowerCase().trim() === "base64" ? body.replace(/\s+/g, "") : "";
    const sizeBytes = cleanB64 ? Math.floor((cleanB64.length * 3) / 4) : Buffer.byteLength(body, "latin1");
    out.attachments.push({ filename, contentType, sizeBytes });
    return;
  }

  const decoded = decodePartBody(body, cte);
  if (/text\/html/i.test(ct)) {
    if (!out.html || decoded.length > out.html.length) out.html = decoded;
  } else if (/text\/plain/i.test(ct) || !ct) {
    if (!out.plain || decoded.length > out.plain.length) out.plain = decoded;
  }
}

async function verifyAndFetchImap(account: ImapAccountConfig, limit = 15): Promise<ImapEmailMessage[]> {
  const client = new MiniImapClient();
  try {
    await client.connect(account.imapHost, account.imapPort);
    await client.command(`LOGIN ${imapQuote(account.email)} ${imapQuote(account.password)}`);
    const selectResp = await client.command("SELECT INBOX");
    const existsMatch = selectResp.match(/\*\s+(\d+)\s+EXISTS/i);
    const total = existsMatch ? parseInt(existsMatch[1]!, 10) : 0;
    if (total <= 0) return [];

    const start = Math.max(1, total - limit + 1);
    const results: ImapEmailMessage[] = [];
    for (let seq = total; seq >= start; seq--) {
      try {
        const resp = await client.command(`FETCH ${seq} (UID RFC822)`);
        const uidMatch = resp.match(/UID\s+(\d+)/i);
        const uid = uidMatch ? parseInt(uidMatch[1]!, 10) : seq;
        const litMatch = resp.match(/RFC822\s*\{(\d+)\}\r\n/i);
        if (!litMatch || litMatch.index === undefined) continue;
        const byteLen = parseInt(litMatch[1]!, 10);
        const startIdx = litMatch.index + litMatch[0].length;
        const rfc822 = resp.slice(startIdx, startIdx + byteLen);
        const { headers } = splitHeadersAndBody(rfc822);
        const fromParsed = parseAddress(headers["from"] || "");
        const subject = decodeRfc2047(headers["subject"] || "(无主题)");
        const dateRaw = headers["date"] || new Date().toISOString();
        const ts = Date.parse(dateRaw) || Date.now();
        const parts = { plain: "", html: "", attachments: [] as MailAttachmentMeta[] };
        extractMimeParts(rfc822, parts);
        results.push({
          id: `imap_${account.id}_${uid}`,
          accountId: account.id,
          accountEmail: account.email,
          uid,
          from: decodeRfc2047(headers["from"] || ""),
          fromName: fromParsed.name,
          fromEmail: fromParsed.email,
          to: decodeRfc2047(headers["to"] || account.email),
          subject,
          date: new Date(ts).toISOString(),
          timestampMs: ts,
          plainBody: parts.plain.slice(0, 60_000),
          htmlBody: parts.html.slice(0, 200_000),
          isSent: fromParsed.email.toLowerCase() === account.email.toLowerCase(),
          read: fromParsed.email.toLowerCase() === account.email.toLowerCase(),
          ...(parts.attachments.length > 0 ? { attachments: parts.attachments } : {}),
        });
      } catch {
        // skip single malformed message
      }
    }
    try {
      await client.command("LOGOUT", 3000);
    } catch {
      // ignore
    }
    return results;
  } finally {
    client.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Minimal Native TLS SMTP Sender (Port 465 SSL/TLS)                          */
/* -------------------------------------------------------------------------- */

function wrapBase64(b64: string): string {
  const clean = b64.replace(/\s+/g, "");
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += 76) {
    lines.push(clean.slice(i, i + 76));
  }
  return lines.join("\r\n");
}

interface InlineCidImage {
  cid: string;
  mimeType: string;
  ext: string;
  base64Data: string;
}

function extractInlineDataUriImages(html: string): { html: string; inlineImages: InlineCidImage[] } {
  const inlineImages: InlineCidImage[] = [];
  let idx = 0;
  const processedHtml = html.replace(
    /(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:image\/(png|jpeg|jpg|gif|webp);base64,([^"']+)\2/gi,
    (_full, prefix: string, quote: string, rawType: string, rawB64: string) => {
      idx += 1;
      const lower = String(rawType).toLowerCase();
      const subtype = lower === "jpg" ? "jpeg" : lower;
      const ext = subtype === "jpeg" ? "jpg" : subtype;
      const cid = `sig_img_${idx}@3pace`;
      inlineImages.push({
        cid,
        mimeType: `image/${subtype}`,
        ext,
        base64Data: String(rawB64).replace(/\s+/g, ""),
      });
      return `${prefix}${quote}cid:${cid}${quote}`;
    },
  );
  return { html: processedHtml, inlineImages };
}

function encodeHeaderValueIfNonAscii(val: string): string {
  const clean = val.replace(/[\r\n"]+/g, " ").trim() || "attachment";
  if (/^[\x20-\x7e]+$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function extractRecipientAddresses(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  const matches = raw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
  if (!matches) return [];
  return Array.from(new Set(matches.map((m) => m.trim().toLowerCase())));
}

function buildSmtpMimeMessage(
  fromEmail: string,
  payload: {
    to: string;
    cc?: string;
    subject: string;
    body: string;
    htmlBody?: string;
    attachments?: MailAttachmentPayload[];
  },
): string {
  const b64Subject = `=?UTF-8?B?${Buffer.from(payload.subject, "utf8").toString("base64")}?=`;
  const toAddresses = extractRecipientAddresses(payload.to);
  const ccAddresses = extractRecipientAddresses(payload.cc);
  const toHeader =
    toAddresses.length > 0 ? toAddresses.map((addr) => `<${addr}>`).join(", ") : `<${payload.to}>`;

  const commonHeaders = [
    `From: <${fromEmail}>`,
    `To: ${toHeader}`,
    ...(ccAddresses.length > 0 ? [`Cc: ${ccAddresses.map((addr) => `<${addr}>`).join(", ")}`] : []),
    `Subject: ${b64Subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(8).toString("hex")}.${Date.now()}@3pace>`,
    `MIME-Version: 1.0`,
  ];

  const htmlRaw = payload.htmlBody?.trim() || "";
  const attachments = Array.isArray(payload.attachments)
    ? payload.attachments.filter((a) => a && a.filename && a.contentBase64)
    : [];

  let bodyContentTypeHeader: string;
  let bodyContentLines: string[];

  if (!htmlRaw) {
    bodyContentTypeHeader = `Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64`;
    bodyContentLines = [wrapBase64(Buffer.from(payload.body, "utf8").toString("base64"))];
  } else {
    const { html: processedHtml, inlineImages } = extractInlineDataUriImages(htmlRaw);
    const altBoundary = `----=_3pace_alt_${crypto.randomBytes(8).toString("hex")}`;
    const plainPart = [
      `--${altBoundary}`,
      `Content-Type: text/plain; charset=UTF-8`,
      `Content-Transfer-Encoding: base64`,
      ``,
      wrapBase64(Buffer.from(payload.body, "utf8").toString("base64")),
    ].join("\r\n");

    let htmlOrRelatedPart: string;
    if (inlineImages.length === 0) {
      htmlOrRelatedPart = [
        `--${altBoundary}`,
        `Content-Type: text/html; charset=UTF-8`,
        `Content-Transfer-Encoding: base64`,
        ``,
        wrapBase64(Buffer.from(processedHtml, "utf8").toString("base64")),
      ].join("\r\n");
    } else {
      const relBoundary = `----=_3pace_rel_${crypto.randomBytes(8).toString("hex")}`;
      const cidParts = inlineImages.map((img) =>
        [
          `--${relBoundary}`,
          `Content-Type: ${img.mimeType}; name="${img.cid}.${img.ext}"`,
          `Content-Transfer-Encoding: base64`,
          `Content-ID: <${img.cid}>`,
          `Content-Disposition: inline; filename="${img.cid}.${img.ext}"`,
          ``,
          wrapBase64(img.base64Data),
        ].join("\r\n"),
      );

      htmlOrRelatedPart = [
        `--${altBoundary}`,
        `Content-Type: multipart/related; type="text/html"; boundary="${relBoundary}"`,
        ``,
        `--${relBoundary}`,
        `Content-Type: text/html; charset=UTF-8`,
        `Content-Transfer-Encoding: base64`,
        ``,
        wrapBase64(Buffer.from(processedHtml, "utf8").toString("base64")),
        ...cidParts,
        `--${relBoundary}--`,
      ].join("\r\n");
    }

    bodyContentTypeHeader = `Content-Type: multipart/alternative; boundary="${altBoundary}"`;
    bodyContentLines = [plainPart, htmlOrRelatedPart, `--${altBoundary}--`];
  }

  if (attachments.length === 0) {
    return [
      ...commonHeaders,
      bodyContentTypeHeader,
      ``,
      ...bodyContentLines,
      `.`,
    ].join("\r\n");
  }

  const mixedBoundary = `----=_3pace_mix_${crypto.randomBytes(8).toString("hex")}`;
  const attachmentParts = attachments.map((att) => {
    const encodedName = encodeHeaderValueIfNonAscii(att.filename);
    const mimeType = (att.contentType || "application/octet-stream").replace(/[\r\n;]+/g, "").trim() || "application/octet-stream";
    return [
      `--${mixedBoundary}`,
      `Content-Type: ${mimeType}; name="${encodedName}"`,
      `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename="${encodedName}"`,
      ``,
      wrapBase64(att.contentBase64),
    ].join("\r\n");
  });

  return [
    ...commonHeaders,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    ``,
    `--${mixedBoundary}`,
    bodyContentTypeHeader,
    ``,
    ...bodyContentLines,
    ...attachmentParts,
    `--${mixedBoundary}--`,
    `.`,
  ].join("\r\n");
}

async function sendSmtpEmail(
  account: ImapAccountConfig,
  payload: {
    to: string;
    cc?: string;
    subject: string;
    body: string;
    htmlBody?: string;
    attachments?: MailAttachmentPayload[];
  },
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = tls.connect(
      { host: account.smtpHost, port: account.smtpPort, servername: account.smtpHost, rejectUnauthorized: false },
      () => {},
    );
    let step = 0;
    let buf = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("SMTP 发送超时"));
    }, 20000);

    const mimeMsg = buildSmtpMimeMessage(account.email, payload);
    const allRecipients = Array.from(
      new Set([
        ...extractRecipientAddresses(payload.to),
        ...extractRecipientAddresses(payload.cc),
      ]),
    );
    const rcptCommands =
      allRecipients.length > 0
        ? allRecipients.map((addr) => `RCPT TO:<${addr}>`)
        : [`RCPT TO:<${payload.to}>`];

    const commands = [
      `EHLO 3pace.local`,
      `AUTH LOGIN`,
      Buffer.from(account.email, "utf8").toString("base64"),
      Buffer.from(account.password, "utf8").toString("base64"),
      `MAIL FROM:<${account.email}>`,
      ...rcptCommands,
      `DATA`,
      mimeMsg,
      `QUIT`,
    ];

    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (!buf.includes("\r\n")) return;
      const lines = buf.split("\r\n");
      buf = lines.pop() || "";
      const last = lines.filter(Boolean).pop() || "";
      if (/^[45]\d\d/.test(last)) {
        clearTimeout(timer);
        socket.destroy();
        reject(new Error(`SMTP 错误: ${last}`));
        return;
      }
      if (/^\d{3}-/.test(last)) return; // multiline greeting/EHLO, wait for final line
      if (step < commands.length) {
        socket.write(`${commands[step++]}\r\n`);
      } else {
        clearTimeout(timer);
        socket.end();
        resolve();
      }
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/* -------------------------------------------------------------------------- */
/* Internal @Bot Collaboration & AI Draft Generator                           */
/* -------------------------------------------------------------------------- */

function buildBotCollabResponse(params: {
  botName: string;
  userText: string;
  forceDraft: boolean;
  action?: "summarize" | "translate" | "draft" | "extract_todos";
  conversationKey: string;
  senderEmail: string;
  senderName: string;
  latestSubject: string;
  latestBody: string;
  fromAccount: string;
  signoffName?: string;
}): { kind: "bot_reply" | "bot_draft"; content: string; draft?: CollabEntry["draft"] } {
  const {
    botName,
    userText,
    forceDraft,
    action,
    conversationKey,
    senderEmail,
    senderName,
    latestSubject,
    latestBody,
    fromAccount,
    signoffName,
  } = params;

  const cleanPlain = (latestBody || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();

  if (action === "summarize") {
    const sentences = cleanPlain
      .split(/(?<=[。！？.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 6)
      .slice(0, 4);
    return {
      kind: "bot_reply",
      content: [
        `### 往来要点总结`,
        `- **对方**：${senderName}（\`${senderEmail}\`）`,
        `- **最新主题**：${latestSubject || "(无主题)"}`,
        ...(sentences.length > 0
          ? sentences.map((s) => `- ${s.slice(0, 140)}${s.length > 140 ? "…" : ""}`)
          : [`- 正文摘要：${cleanPlain.slice(0, 180) || "（暂无正文内容）"}`]),
      ].join("\n"),
    };
  }

  if (action === "translate") {
    const isMostlyEnglish =
      (cleanPlain.match(/[a-zA-Z]/g)?.length ?? 0) > (cleanPlain.match(/[\u4e00-\u9fa5]/g)?.length ?? 0);
    const snippet = cleanPlain.slice(0, 500);
    return {
      kind: "bot_reply",
      content: [
        `### 邮件内容速览与翻译参考`,
        `- **原文主题**：${latestSubject || "(无主题)"}`,
        `- **识别语种**：${isMostlyEnglish ? "英文 → 中文要点" : "中文 → 英文参考"}`,
        "",
        snippet
          ? `> ${snippet}${cleanPlain.length > 500 ? "…" : ""}`
          : "> （未检测到可翻译的纯文本正文）",
        "",
        isMostlyEnglish
          ? `**核心意思**：发件人 **${senderName}** 就「${latestSubject || "该邮件"}」发来通知/沟通，建议重点核对正文中的时间节点、链接或确认动作。`
          : `**English Summary**: Email from **${senderName}** regarding "${latestSubject || "this thread"}". Please review the key details and respond if confirmation is needed.`,
      ].join("\n"),
    };
  }

  if (action === "extract_todos") {
    const dateMatches = cleanPlain.match(
      /(?:\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?|\b\d{1,2}:\d{2}\s*(?:AM|PM|UTC)?)/gi,
    );
    const actionLines = cleanPlain
      .split(/[。！？.!?\n]+/)
      .map((s) => s.trim())
      .filter((s) =>
        /(?:please|confirm|review|reply|action|deadline|due|schedule|meeting|invoice|pay|verify|请|确认|回复|截止|会议|日程|处理|核对|支付)/i.test(
          s,
        ),
      )
      .slice(0, 4);
    return {
      kind: "bot_reply",
      content: [
        `### 提取的待办与日程`,
        ...(actionLines.length > 0
          ? actionLines.map((line) => `- [ ] ${line.slice(0, 120)}${line.length > 120 ? "…" : ""}`)
          : [`- [ ] 查看并确认来自 **${senderName}** 关于「${latestSubject || "(无主题)"}」的邮件`]),
        ...(dateMatches && dateMatches.length > 0
          ? ["", `- **识别到的时间/日期**：${Array.from(new Set(dateMatches)).slice(0, 5).join("、")}`]
          : []),
      ].join("\n"),
    };
  }

  // System notifications channel NEVER generates external email drafts
  if (conversationKey === "3pace-system") {
    const queryTopic = userText.replace(/@\S+/g, "").trim() || "系统通知状态";
    const subjectSummary = latestSubject
      ? `最新系统通知主题为「${latestSubject}」`
      : "当前暂无新的系统通知记录";
    const bodyPreview = (latestBody || "").replace(/\s+/g, " ").trim().slice(0, 140);
    const detailSuffix = bodyPreview ? `（摘要：${bodyPreview}${bodyPreview.length >= 140 ? "…" : ""}）` : "";
    return {
      kind: "bot_reply",
      content: `收到，我已查看 3pace 系统通知流中的最新记录。\n\n- 针对你提到的「${queryTopic}」，${subjectSummary}${detailSuffix}。\n- 如需我帮你排查异常原因或重新执行相关巡检任务，直接在这里继续 @我即可（此会话仅限内部协作，不会对外发邮件）。`,
    };
  }

  const wantsDraft =
    action === "draft" ||
    forceDraft ||
    /草稿|拟|起草|帮我回|回复他|回复一下|写一封|写邮件|发邮件|draft|reply/i.test(userText);

  const cleanSubject = latestSubject.toLowerCase().startsWith("re:")
    ? latestSubject
    : `Re: ${latestSubject || "关于您的邮件"}`;

  if (wantsDraft) {
    const cleanInstruction = userText.replace(/@\S+/g, "").trim();
    const greeting = senderName && !senderName.includes("@") ? `Hi ${senderName},` : "你好，";
    const snippetSummary = (latestBody || "").replace(/\s+/g, " ").trim().slice(0, 90);
    const bodyText = [
      greeting,
      "",
      `感谢来信（关于「${latestSubject || "最新邮件"}」）。`,
      cleanInstruction
        ? `针对你提到的需求，我这边已经确认并整理了最新进展：${cleanInstruction.replace(/^(帮我|请)?(起草|拟|写|回复|生成)(一封|一个|一下)?(邮件|草稿|回复)?[:：，,\s]*/i, "") || "我们已经完成排查并推进中"}。`
        : `关于邮件中提到的「${snippetSummary || "相关事项"}」，我们这边已经收到并正在处理，稍后会同步具体结果。`,
      "",
      "如有其他需要补充的信息，欢迎随时直接回复本邮件。",
      "",
      "Best regards,",
      ...(signoffName ? [signoffName] : []),
    ].join("\n");

    return {
      kind: "bot_draft",
      content: `${botName} 已按你的要求拟好邮件草稿。你可以直接在下方气泡内修改内容，确认无误后点击「一键发送邮件」。`,
      draft: {
        fromAccount: fromAccount || "Gmail (已绑定)",
        to: senderEmail,
        subject: cleanSubject,
        body: bodyText,
        status: "draft",
      },
    };
  }

  // Normal internal discussion reply (NO external email sent!)
  const bodyPreview = (latestBody || "").replace(/\s+/g, " ").trim().slice(0, 140);
  return {
    kind: "bot_reply",
    content: [
      `已帮你结合与 **${senderEmail}** 的往来邮件进行分析（当前为内部协作气泡，不会发送给对方）：`,
      "",
      `- **最新主题**：${latestSubject || "(无主题)"}`,
      bodyPreview ? `- **核心摘要**：${bodyPreview}${bodyPreview.length >= 140 ? "…" : ""}` : "",
      `- **我的建议**：如果这封邮件需要对外正式回复，你可以直接点输入框下方的 **「✨ 拟邮件草稿」** 或说「@${botName} 帮我起草一封回复」，我会把可编辑草稿发到这里供你一键确认发出。`,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

/* -------------------------------------------------------------------------- */
/* 3pace Server Route Handler                                                 */
/* -------------------------------------------------------------------------- */

export interface MailHubRouteResult {
  handled: boolean;
  status: number;
  payload: unknown;
}

export interface MailHubAssistantDefaults {
  botId?: string | null;
  botName?: string | null;
  userName?: string | null;
}

export async function handleMailHubApi(
  dataDir: string,
  methodRaw: string,
  pathnameRaw: string,
  body: Record<string, unknown>,
  assistantDefaults?: MailHubAssistantDefaults,
): Promise<MailHubRouteResult> {
  const normalizedPath = pathnameRaw.startsWith("/api/mail-hub/")
    ? `/_mail-lab/${pathnameRaw.slice("/api/mail-hub/".length)}`
    : pathnameRaw;
  if (!normalizedPath.startsWith("/_mail-lab/")) {
    return { handled: false, status: 404, payload: null };
  }
  const pathname = normalizedPath.split("?")[0]!;
  const method = methodRaw.toUpperCase();

  try {
    if (pathname === "/_mail-lab/accounts" && method === "GET") {
      const state = loadState(dataDir);
      return {
        handled: true,
        status: 200,
        payload: { ok: true, accounts: state.accounts.map(sanitizeAccount) },
      };
    }

    if (pathname === "/_mail-lab/accounts" && method === "POST") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "").trim();
      const imapHost = String(body.imapHost || "").trim();
      const imapPort = Number(body.imapPort || 993);
      const smtpHost = String(body.smtpHost || "").trim();
      const smtpPort = Number(body.smtpPort || 465);
      const provider = String(body.provider || "custom") as ImapAccountConfig["provider"];
      const label = String(body.label || email).trim();

      if (!email || !password || !imapHost) {
        return { handled: true, status: 400, payload: { ok: false, error: "请填写邮箱地址、授权码/密码和 IMAP 服务器地址" } };
      }

      const newAcc: ImapAccountConfig = {
        id: `acc_${crypto.randomBytes(4).toString("hex")}`,
        provider,
        label,
        email,
        imapHost,
        imapPort,
        smtpHost: smtpHost || imapHost.replace(/^imap\./i, "smtp."),
        smtpPort,
        password,
        createdAt: Date.now(),
      };

      const fetched = await verifyAndFetchImap(newAcc, 15);
      newAcc.lastSyncAt = Date.now();

      const state = loadState(dataDir);
      const existingReadIds = new Set(
        state.imapMessages.filter((m) => m.read).map((m) => m.id),
      );
      const mergedFetched = fetched.map((m) =>
        existingReadIds.has(m.id) ? { ...m, read: true } : m,
      );
      state.accounts = [...state.accounts.filter((a) => a.email !== email), newAcc];
      state.imapMessages = [
        ...state.imapMessages.filter((m) => m.accountEmail !== email),
        ...mergedFetched,
      ];
      saveState(dataDir, state);

      return {
        handled: true,
        status: 200,
        payload: { ok: true, account: sanitizeAccount(newAcc), fetchedCount: fetched.length },
      };
    }

    const delMatch = pathname.match(/^\/_mail-lab\/accounts\/([^/]+)$/);
    if (delMatch && method === "DELETE") {
      const id = decodeURIComponent(delMatch[1]!);
      const state = loadState(dataDir);
      state.accounts = state.accounts.filter((a) => a.id !== id);
      state.imapMessages = state.imapMessages.filter((m) => m.accountId !== id);
      saveState(dataDir, state);
      return { handled: true, status: 200, payload: { ok: true } };
    }

    if (pathname === "/_mail-lab/messages" && method === "GET") {
      const state = loadState(dataDir);
      return { handled: true, status: 200, payload: { ok: true, messages: state.imapMessages } };
    }

    if (pathname === "/_mail-lab/messages/mark-read" && method === "POST") {
      const rawIds = Array.isArray(body.ids) ? body.ids : [];
      const idSet = new Set(
        rawIds.map((v) => String(v || "").trim()).filter(Boolean),
      );
      if (idSet.size === 0) {
        return { handled: true, status: 200, payload: { ok: true, updatedCount: 0 } };
      }
      const state = loadState(dataDir);
      let updatedCount = 0;
      for (const msg of state.imapMessages) {
        if (idSet.has(msg.id) && !msg.read) {
          msg.read = true;
          updatedCount += 1;
        }
      }
      if (updatedCount > 0) {
        saveState(dataDir, state);
      }
      return { handled: true, status: 200, payload: { ok: true, updatedCount } };
    }

    if (pathname === "/_mail-lab/sync" && method === "POST") {
      const state = loadState(dataDir);
      const existingReadIds = new Set(
        state.imapMessages.filter((m) => m.read).map((m) => m.id),
      );
      let syncedAccounts = 0;
      let fetchedTotal = 0;
      const errors: string[] = [];

      for (const acc of state.accounts) {
        try {
          const msgs = await verifyAndFetchImap(acc, 15);
          const mergedMsgs = msgs.map((m) =>
            existingReadIds.has(m.id) ? { ...m, read: true } : m,
          );
          acc.lastSyncAt = Date.now();
          acc.lastError = undefined;
          state.imapMessages = [
            ...state.imapMessages.filter((m) => m.accountId !== acc.id),
            ...mergedMsgs,
          ];
          syncedAccounts += 1;
          fetchedTotal += mergedMsgs.length;
        } catch (err) {
          acc.lastError = err instanceof Error ? err.message : String(err);
          errors.push(`${acc.email}: ${acc.lastError}`);
        }
      }
      saveState(dataDir, state);
      return { handled: true, status: 200, payload: { ok: true, syncedAccounts, fetchedTotal, errors } };
    }

    if (pathname === "/_mail-lab/signatures" && method === "GET") {
      const signatures = loadMailSignatures(dataDir);
      return {
        handled: true,
        status: 200,
        payload: { ok: true, signatures },
      };
    }

    if (pathname === "/_mail-lab/signatures" && (method === "PUT" || method === "POST")) {
      const accountKey = String(body.accountKey || "default").trim() || "default";
      const enabled = Boolean(body.enabled);
      const html = typeof body.html === "string" ? body.html : "";
      const record: MailSignatureRecord = {
        accountKey,
        enabled,
        html,
        updatedAt: Date.now(),
      };
      const existing = loadMailSignatures(dataDir);
      const next = [...existing.filter((s) => s.accountKey !== accountKey), record];
      saveMailSignatures(dataDir, next);
      return {
        handled: true,
        status: 200,
        payload: { ok: true, signature: record, signatures: next },
      };
    }

    if (pathname === "/_mail-lab/send" && method === "POST") {
      const accountId = String(body.accountId || "").trim();
      const to = String(body.to || "").trim();
      const cc = typeof body.cc === "string" ? body.cc.trim() : "";
      const subject = String(body.subject || "(无主题)").trim();
      const textBody = String(body.body || "").trim();
      const callerHtmlBody = typeof body.htmlBody === "string" ? body.htmlBody.trim() : "";
      const useSignature = body.useSignature !== false;
      const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
      const attachments: MailAttachmentPayload[] = rawAttachments
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const rec = item as Record<string, unknown>;
          const filename = String(rec.filename || "").trim();
          const rawB64 = String(rec.contentBase64 || "").trim();
          const contentBase64 = rawB64.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
          const contentType = String(rec.contentType || "application/octet-stream").trim();
          if (!filename || !contentBase64) return null;
          return { filename, contentBase64, contentType };
        })
        .filter((a): a is MailAttachmentPayload => Boolean(a));

      const state = loadState(dataDir);
      const acc = state.accounts.find((a) => a.id === accountId || a.email === accountId);
      if (!acc) {
        return { handled: true, status: 200, payload: { ok: true, delegateTo3pace: true } };
      }

      const effectiveSig = useSignature ? resolveEffectiveMailSignature(dataDir, acc.id) : null;
      let finalHtmlBody: string | undefined;
      if (callerHtmlBody) {
        finalHtmlBody = effectiveSig
          ? `${callerHtmlBody}<div style="margin-top:16px;">${effectiveSig.html}</div>`
          : callerHtmlBody;
      } else if (effectiveSig) {
        finalHtmlBody = buildHtmlEmailWithSignature(textBody, effectiveSig.html);
      }

      await sendSmtpEmail(acc, {
        to,
        ...(cc ? { cc } : {}),
        subject,
        body: textBody,
        ...(finalHtmlBody ? { htmlBody: finalHtmlBody } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      const sentMsg: ImapEmailMessage = {
        id: `imap_sent_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        accountId: acc.id,
        accountEmail: acc.email,
        uid: Date.now(),
        from: acc.email,
        fromName: acc.label || acc.email,
        fromEmail: acc.email,
        to,
        subject,
        date: new Date().toISOString(),
        timestampMs: Date.now(),
        plainBody: textBody,
        htmlBody: finalHtmlBody || "",
        isSent: true,
        read: true,
        ...(attachments.length > 0
          ? {
              attachments: attachments.map((a) => ({
                filename: a.filename,
                contentType: a.contentType,
                sizeBytes: Math.floor((a.contentBase64.length * 3) / 4),
              })),
            }
          : {}),
      };
      state.imapMessages.push(sentMsg);
      saveState(dataDir, state);
      return { handled: true, status: 200, payload: { ok: true, delegateTo3pace: false, message: sentMsg } };
    }

    if (pathname === "/_mail-lab/collab" && method === "GET") {
      const state = loadState(dataDir);
      return { handled: true, status: 200, payload: { ok: true, entries: state.collab } };
    }

    if (pathname === "/_mail-lab/collab/message" && method === "POST") {
      const conversationKey = String(body.conversationKey || "").trim();
      const userText = String(body.text || "").trim();
      const botId = String(body.botId || assistantDefaults?.botId || "bot_assistant").trim();
      const botName = String(body.botName || assistantDefaults?.botName || "个人助理").trim();
      const signoffName = assistantDefaults?.userName?.trim() || undefined;
      const forceDraft = Boolean(body.forceDraft);
      const ephemeral = Boolean(body.ephemeral);
      const rawAction = typeof body.action === "string" ? body.action.trim() : "";
      const action =
        rawAction === "summarize" ||
        rawAction === "translate" ||
        rawAction === "draft" ||
        rawAction === "extract_todos"
          ? rawAction
          : undefined;
      const senderEmail = String(body.senderEmail || conversationKey).trim();
      const senderName = String(body.senderName || senderEmail).trim();
      const latestSubject = String(body.latestSubject || "").trim();
      const latestBody = String(body.latestBody || "").trim();
      const fromAccount = String(body.fromAccount || "Gmail").trim();

      if (!conversationKey || (!userText && !forceDraft && !action)) {
        return { handled: true, status: 400, payload: { ok: false, error: "缺少会话或消息内容" } };
      }

      const aiResp = buildBotCollabResponse({
        botName,
        userText: userText || `@${botName} 请帮我起草一封回复草稿`,
        forceDraft,
        action,
        conversationKey,
        senderEmail,
        senderName,
        latestSubject,
        latestBody,
        fromAccount,
        signoffName,
      });

      if (ephemeral) {
        return { handled: true, status: 200, payload: { ok: true, result: aiResp } };
      }

      const now = Date.now();
      const state = loadState(dataDir);
      const created: CollabEntry[] = [];

      if (userText) {
        const userNote: CollabEntry = {
          id: `note_${now}_${crypto.randomBytes(3).toString("hex")}`,
          conversationKey,
          kind: "user_note",
          content: userText,
          timestampMs: now,
        };
        state.collab.push(userNote);
        created.push(userNote);
      }

      const botEntry: CollabEntry = {
        id: `bot_${now + 1}_${crypto.randomBytes(3).toString("hex")}`,
        conversationKey,
        kind: aiResp.kind,
        botId,
        botName,
        content: aiResp.content,
        timestampMs: now + 1,
        ...(aiResp.draft ? { draft: aiResp.draft } : {}),
      };
      state.collab.push(botEntry);
      created.push(botEntry);
      saveState(dataDir, state);

      return { handled: true, status: 200, payload: { ok: true, created } };
    }

    const patchDraftMatch = pathname.match(/^\/_mail-lab\/collab\/draft\/([^/]+)$/);
    if (patchDraftMatch && method === "PATCH") {
      const id = decodeURIComponent(patchDraftMatch[1]!);
      const state = loadState(dataDir);
      const target = state.collab.find((e) => e.id === id && e.draft);
      if (!target || !target.draft) {
        return { handled: true, status: 404, payload: { ok: false, error: "草稿不存在" } };
      }
      if (typeof body.subject === "string") target.draft.subject = body.subject;
      if (typeof body.body === "string") target.draft.body = body.body;
      if (typeof body.fromAccount === "string") target.draft.fromAccount = body.fromAccount;
      if (body.status === "sent") {
        target.draft.status = "sent";
        target.draft.sentAt = Date.now();
      }
      saveState(dataDir, state);
      return { handled: true, status: 200, payload: { ok: true, entry: target } };
    }

    return { handled: true, status: 404, payload: { ok: false, error: "Not found" } };
  } catch (err) {
    return {
      handled: true,
      status: 500,
      payload: { ok: false, error: err instanceof Error ? err.message : String(err) },
    };
  }
}
