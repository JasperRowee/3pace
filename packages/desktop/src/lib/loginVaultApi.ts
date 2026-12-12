export interface SavedSiteCredentialItem {
  origin: string;
  username?: string;
  savedAt: number;
}

export interface SubmitLoginChallengeExtendedPayload {
  action: "submit" | "fetch_email_otp" | "use_saved" | "clear_saved" | "cancel";
  credentials?: Record<string, string>;
  remember?: boolean;
  authorizeEmailOtp?: boolean;
  alwaysAllowOtp?: boolean;
}

export interface SubmitLoginChallengeExtendedResult {
  ok: boolean;
  status?: string;
  otpFetched?: boolean;
  otpMode?: "credentials" | "otp_permission" | "otp_manual";
  cleared?: boolean;
  error?: string;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

async function vaultReqJson<T = unknown>(
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  try {
    const res = await fetch(`${API_ORIGIN}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, data: text ? (JSON.parse(text) as T) : null };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

export const loginVaultApi = {
  async listSiteCredentials(): Promise<SavedSiteCredentialItem[]> {
    const res = await vaultReqJson<{ ok?: boolean; credentials?: SavedSiteCredentialItem[] }>(
      "/api/site-credentials",
    );
    if (!res.ok || !Array.isArray(res.data?.credentials)) return [];
    return res.data.credentials;
  },

  async removeSiteCredential(origin: string): Promise<{ ok: boolean; removed?: boolean; error?: string }> {
    const res = await vaultReqJson<{ ok?: boolean; removed?: boolean; error?: string }>(
      `/api/site-credentials/${encodeURIComponent(origin)}`,
      { method: "DELETE" },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      removed: res.data?.removed,
      error: res.data?.error ?? (!res.ok ? `清除失败 (HTTP ${res.status})` : undefined),
    };
  },

  async submitLoginChallenge(
    cardId: string,
    payload: SubmitLoginChallengeExtendedPayload,
  ): Promise<SubmitLoginChallengeExtendedResult> {
    const res = await vaultReqJson<SubmitLoginChallengeExtendedResult>(
      `/api/cards/${encodeURIComponent(cardId)}/submit-login`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      status: res.data?.status,
      otpFetched: res.data?.otpFetched,
      otpMode: res.data?.otpMode,
      cleared: res.data?.cleared,
      error: res.data?.error ?? (!res.ok ? `登录提交失败 (HTTP ${res.status})` : undefined),
    };
  },
};
