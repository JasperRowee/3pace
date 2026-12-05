import { Button } from "@3pace/ui";
import { Check, Copy, Plug, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { SettingsGroup } from "./SettingsRow.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

interface PublicMcpSnippet {
  path?: string;
  config?: Record<string, unknown>;
  json?: string | Record<string, unknown>;
}

export interface PublicMcpConfigClient {
  scriptPath?: string;
  apiUrl?: string;
  env?: Record<string, string>;
  claudeDesktopJson?: string | Record<string, unknown>;
  cursorJson?: string | Record<string, unknown>;
  antigravityJson?: string | Record<string, unknown>;
  snippets?: {
    cursor?: PublicMcpSnippet;
    claudeDesktop?: PublicMcpSnippet;
    antigravity?: PublicMcpSnippet;
  };
}

type McpClientTab = "cursor" | "claude" | "antigravity";

const CLIENT_TABS: ReadonlyArray<{ id: McpClientTab; label: string; hint: string }> = [
  { id: "cursor", label: "Cursor", hint: "粘贴到 ~/.cursor/mcp.json 或项目 .cursor/mcp.json" },
  {
    id: "claude",
    label: "Claude Desktop",
    hint: "粘贴到 ~/Library/Application Support/Claude/claude_desktop_config.json",
  },
  { id: "antigravity", label: "Antigravity", hint: "粘贴到 Antigravity MCP 配置文件中" },
];

function formatJsonBlock(raw: string | Record<string, unknown> | undefined): string {
  if (!raw) return "";
  if (typeof raw === "string") {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  }
  return JSON.stringify(raw, null, 2);
}

export function PublicMcpServerCard({ compact = false }: { compact?: boolean }) {
  const [config, setConfig] = useState<PublicMcpConfigClient | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<McpClientTab>("cursor");
  const [copied, setCopied] = useState(false);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/mcp/public-config`);
      if (!res.ok) {
        setError(`无法获取 MCP 配置 (HTTP ${res.status})`);
        return;
      }
      const data = (await res.json()) as PublicMcpConfigClient;
      setConfig(data);
    } catch {
      setError("无法连接本机 3pace 服务，请确认服务正在运行");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const resolvedApiUrl = config?.apiUrl || config?.env?.THREE_PACE_API_URL || "";

  const activeJson = config
    ? activeTab === "cursor"
      ? formatJsonBlock(config.cursorJson ?? config.snippets?.cursor?.json ?? config.snippets?.cursor?.config)
      : activeTab === "claude"
        ? formatJsonBlock(
            config.claudeDesktopJson ?? config.snippets?.claudeDesktop?.json ?? config.snippets?.claudeDesktop?.config,
          )
        : formatJsonBlock(
            config.antigravityJson ?? config.snippets?.antigravity?.json ?? config.snippets?.antigravity?.config,
          )
    : "";

  const activeMeta = CLIENT_TABS.find((t) => t.id === activeTab) ?? CLIENT_TABS[0]!;

  const handleCopy = async () => {
    if (!activeJson) return;
    await navigator.clipboard.writeText(activeJson);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const innerContent = (
    <div className="flex flex-col gap-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="MCP 客户端配置"
          className="inline-flex rounded-[8px] p-0.5"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {CLIENT_TABS.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setActiveTab(t.id);
                  setCopied(false);
                }}
                className="rounded-[6px] px-2.5 py-1 transition-colors cursor-pointer border-0"
                style={{
                  fontSize: 12,
                  fontWeight: active ? 550 : 450,
                  background: active ? "var(--bg-elevated)" : "transparent",
                  color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  boxShadow: active ? "var(--shadow-xs)" : "none",
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="ghost" disabled={loading} onClick={() => void loadConfig()}>
            <RefreshCw size={12} className={loading ? "animate-spin" : undefined} />
            <span>刷新</span>
          </Button>
          <Button size="xs" variant="primary" disabled={!activeJson} onClick={() => void handleCopy()}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "已复制配置" : "一键复制"}</span>
          </Button>
        </div>
      </div>

      <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", lineHeight: 1.5 }}>
        让 Cursor、Claude Desktop 或 Antigravity 等外部 AI 客户端直接读写你的 3pace 文档、表格与消息。{activeMeta.hint}。
      </div>

      {config ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: "var(--ink-muted)" }}>
          {resolvedApiUrl ? (
            <span
              className="font-mono-code rounded-[6px] px-2 py-0.5"
              style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
            >
              API: {resolvedApiUrl}
            </span>
          ) : null}
          {config.scriptPath ? (
            <span
              className="font-mono-code max-w-full truncate rounded-[6px] px-2 py-0.5"
              style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              title={config.scriptPath}
            >
              Entry: {config.scriptPath}
            </span>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div
          className="rounded-[10px] px-3 py-2.5 text-[12px]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            color: "var(--status-danger)",
          }}
        >
          {error}
        </div>
      ) : (
        <pre
          className="font-mono-code m-0 max-h-[210px] overflow-auto rounded-[10px] p-3 text-[11.5px] leading-relaxed select-text"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            color: "var(--ink-primary)",
          }}
        >
          <code>{loading && !activeJson ? "正在读取本机 MCP 配置…" : activeJson || "{}"}</code>
        </pre>
      )}
    </div>
  );

  if (compact) {
    return (
      <section className="flex flex-col gap-1 pt-2">
        <div
          className="flex items-center justify-between pb-1.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
            <Plug size={13} />
            <span>对外开放 3pace MCP Server</span>
          </span>
          <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>Stdio / Local API</span>
        </div>
        {innerContent}
      </section>
    );
  }

  return (
    <SettingsGroup
      title="对外开放 3pace MCP Server"
      hint={config ? "已就绪" : undefined}
    >
      {innerContent}
    </SettingsGroup>
  );
}
