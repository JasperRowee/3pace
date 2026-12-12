/**
 * Track 1D desktop client for idle auto-update of local AI CLIs (codex, claude).
 * Uses the same base-URL convention as other standalone desktop *Api.ts modules.
 */

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export type ManagedCliId = "codex" | "claude";
export type CliInstallMethod = "homebrew" | "npm" | "unknown";
export type CliUpdateResultStatus =
  | "up_to_date"
  | "update_available"
  | "upgraded"
  | "deferred_busy"
  | "not_installed"
  | "error";

export interface CliPerToolState {
  cli: ManagedCliId;
  packageName: string;
  binaryPath: string | null;
  realPath: string | null;
  current: string | null;
  latest: string | null;
  method: CliInstallMethod;
  updateAvailable: boolean;
  lastResult: CliUpdateResultStatus | null;
  lastMessage: string | null;
  lastUpdatedAt: number | null;
}

export interface CliUpdateStatusResponse {
  ok: boolean;
  enabled: boolean;
  lastCheckAt: number | null;
  perCli: Record<ManagedCliId, CliPerToolState>;
  checking?: boolean;
  upgrading?: boolean;
  deferredUntil?: number | null;
  deferredAttempts?: number;
  activeAiRuns?: number;
  deferred?: boolean;
  reason?: string;
  upgraded?: ManagedCliId[];
  errors?: Array<{ cli: ManagedCliId; error: string }>;
  error?: string;
}

async function requestCliUpdate(init?: RequestInit): Promise<CliUpdateStatusResponse | null> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/engines/cli-update`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as CliUpdateStatusResponse) : null;
    if (!data) return null;
    return data;
  } catch {
    return null;
  }
}

export const cliUpdateApi = {
  getStatus: (): Promise<CliUpdateStatusResponse | null> =>
    requestCliUpdate({ method: "GET" }),

  setEnabled: (enabled: boolean): Promise<CliUpdateStatusResponse | null> =>
    requestCliUpdate({
      method: "POST",
      body: JSON.stringify({ action: "setEnabled", enabled }),
    }),

  check: (): Promise<CliUpdateStatusResponse | null> =>
    requestCliUpdate({
      method: "POST",
      body: JSON.stringify({ action: "check" }),
    }),

  upgrade: (cli?: ManagedCliId): Promise<CliUpdateStatusResponse | null> =>
    requestCliUpdate({
      method: "POST",
      body: JSON.stringify({ action: "upgrade", ...(cli ? { cli } : {}) }),
    }),
};
