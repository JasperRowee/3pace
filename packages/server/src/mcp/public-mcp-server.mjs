#!/usr/bin/env node
/**
 * Standalone External 3pace MCP Server (stdio, JSON-RPC 2.0, zero dependencies).
 * Connects external MCP clients (Cursor, Claude Desktop, Antigravity, etc.)
 * to a running 3pace local server over HTTP.
 */
import readline from "node:readline";

const API_URL = (process.env.THREE_PACE_API_URL || "http://127.0.0.1:19300").replace(/\/+$/, "");
const API_TOKEN = (process.env.THREE_PACE_API_TOKEN || "").trim();

const TOOLS = [
  {
    name: "three_pace_list_docs",
    description:
      "List documents, sheets, slides, and PDF templates in the 3pace workspace (optionally filtered by kind, projectId, or query).",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          description: "Optional kind filter: doc | sheet | pdf_template | board | slide | design | code | media",
        },
        projectId: {
          type: "string",
          description: "Optional projectId filter.",
        },
        query: {
          type: "string",
          description: "Optional case-insensitive title/content search filter.",
        },
      },
    },
  },
  {
    name: "three_pace_read_doc",
    description: "Read full content and metadata of a 3pace doc by its id or title.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Document ID (preferred if known).",
        },
        title: {
          type: "string",
          description: "Document title (exact or partial match when id is omitted).",
        },
      },
    },
  },
  {
    name: "three_pace_create_doc",
    description: "Create a new document, sheet, slide deck, or pdf_template in 3pace.",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Document title.",
        },
        kind: {
          type: "string",
          enum: ["doc", "sheet", "pdf_template", "board", "slide", "design", "code", "media"],
          description: "Document kind (default: 'doc').",
        },
        content: {
          type: "string",
          description: "Document body (Markdown, plain text, or structured JSON for pdf_template).",
        },
        projectId: {
          type: "string",
          description: "Optional project ID.",
        },
        groupId: {
          type: "string",
          description: "Optional group ID.",
        },
        visibility: {
          type: "string",
          enum: ["private", "shared"],
          description: "Document visibility (default: 'private').",
        },
      },
      required: ["title"],
    },
  },
  {
    name: "three_pace_append_doc",
    description: "Append a structured Markdown section to an existing 3pace document with optional deduplication key.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Target document ID.",
        },
        heading: {
          type: "string",
          description: "Optional section heading (auto-prefixed with '## ' if no '#' prefix).",
        },
        content: {
          type: "string",
          description: "Markdown content to append.",
        },
        dedupeKey: {
          type: "string",
          description: "Optional idempotency key to avoid duplicate appends.",
        },
      },
      required: ["id", "content"],
    },
  },
  {
    name: "three_pace_export_pdf",
    description: "Render a 3pace doc, pdf_template, or slide deck into an A4 / 16:9 vector PDF file.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Target document ID.",
        },
        landscape: {
          type: "boolean",
          description: "Optional landscape page orientation.",
        },
        filename: {
          type: "string",
          description: "Optional output PDF filename.",
        },
      },
      required: ["id"],
    },
  },
  {
    name: "three_pace_list_groups",
    description: "List 3pace groups and conversation threads (group rooms and bot DMs).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "three_pace_read_messages",
    description: "Read recent messages from a specific 3pace thread.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: {
          type: "string",
          description: "Target thread ID.",
        },
        limit: {
          type: "integer",
          description: "Optional maximum number of most recent messages to return (default: 50).",
        },
      },
      required: ["threadId"],
    },
  },
  {
    name: "three_pace_send_message",
    description: "Post a message into a 3pace thread.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: {
          type: "string",
          description: "Target thread ID.",
        },
        text: {
          type: "string",
          description: "Message text to send.",
        },
      },
      required: ["threadId", "text"],
    },
  },
  {
    name: "three_pace_list_mini_apps",
    description: "List all MiniApps configured in the 3pace workspace.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

function sendJson(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  sendJson({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  sendJson({ jsonrpc: "2.0", id, error: { code, message } });
}

async function callApi(method, endpoint, body) {
  const headers = {};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (API_TOKEN) {
    headers.Authorization = `Bearer ${API_TOKEN}`;
  }
  const res = await fetch(`${API_URL}${endpoint}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { ok: res.ok, raw: text };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, ...(typeof data === "object" && data !== null ? data : { error: String(data) }) };
  }
  return data;
}

function serializeDocResourceText(doc) {
  if (doc.kind === "sheet" && Array.isArray(doc.sheets) && doc.sheets.length > 0) {
    const lines = [];
    for (const tab of doc.sheets) {
      if (doc.sheets.length > 1) lines.push(`# ${tab.title || "Sheet"}`);
      for (const row of tab.rows || []) {
        lines.push((row || []).map((c) => String(c?.raw ?? "")).join(","));
      }
    }
    return { mimeType: "text/csv", text: lines.join("\n") };
  }
  if (doc.kind === "slide" && Array.isArray(doc.slides) && doc.slides.length > 0) {
    const text = doc.slides
      .map((s, idx) => `## Slide ${idx + 1}: ${s.title || ""}\n${(s.bullets || []).map((b) => `- ${b}`).join("\n")}`)
      .join("\n\n");
    return { mimeType: "text/markdown", text };
  }
  if (doc.kind === "pdf_template") {
    const trimmed = String(doc.content || "").trim();
    return {
      mimeType: trimmed.startsWith("{") ? "application/json" : "text/markdown",
      text: String(doc.content || ""),
    };
  }
  return {
    mimeType: doc.kind === "code" ? "text/plain" : "text/markdown",
    text: String(doc.content || ""),
  };
}

function docMimeType(doc) {
  if (doc.kind === "sheet") return "text/csv";
  if (doc.kind === "pdf_template") return "application/json";
  if (doc.kind === "code") return "text/plain";
  return "text/markdown";
}

async function handleToolCall(name, args = {}) {
  const safeArgs = args && typeof args === "object" ? args : {};

  if (name === "three_pace_list_docs") {
    const snap = await callApi("GET", "/api/bootstrap");
    if (snap && snap.ok === false) return snap;
    let docs = Array.isArray(snap.docs) ? snap.docs : [];
    const kind = typeof safeArgs.kind === "string" ? safeArgs.kind.trim().toLowerCase() : "";
    const projectId = typeof safeArgs.projectId === "string" ? safeArgs.projectId.trim() : "";
    const query = typeof safeArgs.query === "string" ? safeArgs.query.trim().toLowerCase() : "";
    if (kind) docs = docs.filter((d) => String(d.kind || "").toLowerCase() === kind);
    if (projectId) docs = docs.filter((d) => d.projectId === projectId);
    if (query) {
      docs = docs.filter(
        (d) =>
          String(d.title || "").toLowerCase().includes(query) ||
          String(d.content || "").toLowerCase().includes(query),
      );
    }
    return {
      ok: true,
      count: docs.length,
      docs: docs.map((d) => ({
        id: d.id,
        title: d.title,
        kind: d.kind,
        projectId: d.projectId ?? null,
        groupId: d.groupId ?? null,
        visibility: d.visibility,
        updatedAt: d.updatedAt,
      })),
    };
  }

  if (name === "three_pace_read_doc") {
    const id = typeof safeArgs.id === "string" ? safeArgs.id.trim() : "";
    const title = typeof safeArgs.title === "string" ? safeArgs.title.trim() : "";
    if (!id && !title) {
      return { ok: false, error: "Either id or title is required" };
    }
    const snap = await callApi("GET", "/api/bootstrap");
    if (snap && snap.ok === false) return snap;
    const docs = Array.isArray(snap.docs) ? snap.docs : [];
    let doc = id ? docs.find((d) => d.id === id) : null;
    if (!doc && title) {
      const lower = title.toLowerCase();
      doc =
        docs.find((d) => String(d.title || "").toLowerCase() === lower) ||
        docs.find((d) => String(d.title || "").toLowerCase().includes(lower));
    }
    if (!doc) {
      return { ok: false, error: `Doc not found: ${id || title}` };
    }
    return { ok: true, doc };
  }

  if (name === "three_pace_create_doc") {
    const title = typeof safeArgs.title === "string" && safeArgs.title.trim() ? safeArgs.title.trim() : "Untitled Doc";
    return await callApi("POST", "/api/docs", {
      title,
      kind: typeof safeArgs.kind === "string" && safeArgs.kind.trim() ? safeArgs.kind.trim() : "doc",
      content: typeof safeArgs.content === "string" ? safeArgs.content : "",
      ...(typeof safeArgs.projectId === "string" && safeArgs.projectId.trim() ? { projectId: safeArgs.projectId.trim() } : {}),
      ...(typeof safeArgs.groupId === "string" && safeArgs.groupId.trim() ? { groupId: safeArgs.groupId.trim() } : {}),
      ...(safeArgs.visibility === "shared" || safeArgs.visibility === "private" ? { visibility: safeArgs.visibility } : {}),
    });
  }

  if (name === "three_pace_append_doc") {
    const id = typeof safeArgs.id === "string" ? safeArgs.id.trim() : "";
    if (!id) return { ok: false, error: "id is required" };
    return await callApi("POST", `/api/docs/${encodeURIComponent(id)}/append`, {
      heading: typeof safeArgs.heading === "string" ? safeArgs.heading : "",
      content: typeof safeArgs.content === "string" ? safeArgs.content : "",
      ...(typeof safeArgs.dedupeKey === "string" && safeArgs.dedupeKey.trim() ? { dedupeKey: safeArgs.dedupeKey.trim() } : {}),
    });
  }

  if (name === "three_pace_export_pdf") {
    const id = typeof safeArgs.id === "string" ? safeArgs.id.trim() : "";
    if (!id) return { ok: false, error: "id is required" };
    return await callApi("POST", `/api/docs/${encodeURIComponent(id)}/export-pdf`, {
      ...(typeof safeArgs.landscape === "boolean" ? { landscape: safeArgs.landscape } : {}),
      ...(typeof safeArgs.filename === "string" && safeArgs.filename.trim() ? { filename: safeArgs.filename.trim() } : {}),
    });
  }

  if (name === "three_pace_list_groups") {
    const snap = await callApi("GET", "/api/bootstrap");
    if (snap && snap.ok === false) return snap;
    const groups = Array.isArray(snap.groups) ? snap.groups : [];
    const threads = Array.isArray(snap.threads) ? snap.threads : [];
    return {
      ok: true,
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        threadId: g.threadId,
        projectId: g.projectId ?? null,
        memberBotIds: g.memberBotIds ?? [],
      })),
      threads: threads.map((t) => ({
        id: t.id,
        kind: t.kind,
        title: t.title,
        subtitle: t.subtitle ?? "",
        lastMessageAt: t.lastMessageAt,
      })),
    };
  }

  if (name === "three_pace_read_messages") {
    const threadId = typeof safeArgs.threadId === "string" ? safeArgs.threadId.trim() : "";
    if (!threadId) return { ok: false, error: "threadId is required" };
    const limit =
      typeof safeArgs.limit === "number" && Number.isFinite(safeArgs.limit)
        ? Math.max(1, Math.min(200, Math.round(safeArgs.limit)))
        : 50;
    return await callApi("GET", `/api/threads/${encodeURIComponent(threadId)}/messages?limit=${limit}`);
  }

  if (name === "three_pace_send_message") {
    const threadId = typeof safeArgs.threadId === "string" ? safeArgs.threadId.trim() : "";
    const text = typeof safeArgs.text === "string" ? safeArgs.text : "";
    if (!threadId || !text.trim()) {
      return { ok: false, error: "threadId and non-empty text are required" };
    }
    return await callApi("POST", `/api/threads/${encodeURIComponent(threadId)}/messages`, { text });
  }

  if (name === "three_pace_list_mini_apps") {
    const snap = await callApi("GET", "/api/bootstrap");
    if (snap && snap.ok === false) return snap;
    const miniApps = Array.isArray(snap.miniApps) ? snap.miniApps : [];
    return {
      ok: true,
      count: miniApps.length,
      miniApps: miniApps.map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description ?? "",
        kind: a.kind,
        url: a.url ?? null,
        visibility: a.visibility ?? "private",
        projectId: a.projectId ?? null,
      })),
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

async function handleResourcesList() {
  const snap = await callApi("GET", "/api/bootstrap");
  if (snap && snap.ok === false) {
    return { resources: [] };
  }
  const docs = Array.isArray(snap.docs) ? snap.docs : [];
  return {
    resources: docs.map((d) => ({
      uri: `3pace://docs/${d.id}`,
      name: d.title || d.id,
      description: `${d.kind || "doc"} (${d.visibility || "private"})`,
      mimeType: docMimeType(d),
    })),
  };
}

async function handleResourceRead(uri) {
  const match = String(uri || "").match(/^3pace:\/\/docs\/(.+)$/);
  if (!match?.[1]) {
    throw new Error(`Unsupported resource URI: ${uri}`);
  }
  const docId = decodeURIComponent(match[1]);
  const snap = await callApi("GET", "/api/bootstrap");
  if (snap && snap.ok === false) {
    throw new Error(snap.error || "Failed to fetch 3pace bootstrap");
  }
  const docs = Array.isArray(snap.docs) ? snap.docs : [];
  const doc = docs.find((d) => d.id === docId);
  if (!doc) {
    throw new Error(`Document not found: ${docId}`);
  }
  const serialized = serializeDocResourceText(doc);
  return {
    contents: [
      {
        uri: `3pace://docs/${doc.id}`,
        mimeType: serialized.mimeType,
        text: serialized.text,
      },
    ],
  };
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;

  // Notifications (including notifications/initialized) require no response
  if (id === undefined || id === null || method === "notifications/initialized") {
    return;
  }

  try {
    if (method === "initialize") {
      sendResult(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "3pace-mcp", version: "0.3.0" },
      });
      return;
    }

    if (method === "ping") {
      sendResult(id, {});
      return;
    }

    if (method === "tools/list") {
      sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      const output = await handleToolCall(toolName, toolArgs);
      const isError = Boolean(output && output.ok === false);
      sendResult(id, {
        content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
        ...(isError ? { isError: true } : {}),
      });
      return;
    }

    if (method === "resources/list") {
      const result = await handleResourcesList();
      sendResult(id, result);
      return;
    }

    if (method === "resources/read") {
      const result = await handleResourceRead(params?.uri);
      sendResult(id, result);
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : String(err));
  }
});
